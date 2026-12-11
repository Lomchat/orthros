# Browser ports: games whose engine runs as browser code

Orthros runs games in the Win32 emulator and browser ports. All are declared by `data/games/<game>/manifest.json`, listed on the same home,
served by the same server (`src/server/server.js`, `orthros.service`) on the same origin. The version's `runtime` says
which kind it is:

- **`win32`** (the default): the unmodified Windows game in Orthros' own emulator (`src/cpu`, `src/loader`, `src/win32`,
  `src/gfx`, ...), written from scratch.
- **`goldsrc`**: a browser port. The game's original files run on a pinned third-party GoldSrc engine, Xash3D FWGS
  compiled to WebAssembly, with the game's client/server/menu modules compiled to WebAssembly too. Its page is
  `src/ports/goldsrc/`; it never loads the Win32 runtime, and the Win32 runtime never imports it.
- **`re3`**: a browser port. The game's original files run on a decompiled engine of the re3 family (reVC: Grand Theft
  Auto: Vice City's) compiled to WebAssembly, single player. Its page is `src/ports/re3/`; see "re3 ports" below.
- **`minecraft`**: a Minecraft: Java Edition server players join from the browser, through a pinned third-party web
  client of the game's protocol and Orthros' gateway. Its page is `src/ports/minecraft/`; see "Minecraft ports" below.

Nothing in the code names a game: engine release, game directory, modules, maps and server ports come from the manifest.

OpenMW ports use `runtime: "openmw"`, their own page and a pinned OpenMW-Web engine. Their
multiplayer uses a native world gateway and simulation peers, proxied on the same origin.
See [OpenMW installation, pending data and validation](openmw.md). Several mods of the Vanilla+ profile are still
missing. A modded OpenMW game is a game of its own on the home (`modified`: its "Modified" tag), its version holding
only its mod stack: `requires` puts the original game's version's files beneath it, as for the ports below. Every game page — Windows games and ports — has the same frame (header, loading screen, account, saves):
[docs/game-frame.md](game-frame.md).

## Where things are

| Path | Content | In Git |
| --- | --- | --- |
| `src/server/ports/goldsrc.js` | manifest checks, engine availability, multiplayer relay, linked game tree of the dedicated server | yes |
| `src/ports/goldsrc/` | the port's page (`play.html`, `play.js`, `storage.js`, `style.css`), `bsp-reads.js` (a map's load announced, below "Map loads announced") | yes |
| `src/server/ports/re3.js`, `src/ports/re3/` | the re3 ports' manifest checks and engine availability; their page (`play.html`, `play.js`, `profile.js`, `style.css`; their ini files through `src/shared/ini.js`) | yes |
| `tools/re3/` | `lock.json` (the engine's pinned sources — Orthros' fork —, image, Emscripten ports and digests), `build.sh` (the engine from source), `patches/` (a build's own patches), `check.mjs` (browser check), `perf.mjs` (frame cost) | yes |
| `tools/goldsrc/` | `lock.json` (pinned upstream sources and artifacts, SHA-256), `install-engine.py`, `build-server.sh`, `build-modules.sh` with `patches/` (`hl-arsenal/`: the mod) and `cmake/` (game modules from source), `release-gamefiles.py` (a release's archives as loose game files), `bot-nav.mjs` (bots' navigation meshes), `server.mjs` (dedicated server), `orthros-goldsrc@.service`, `check.mjs` (browser check), `perf.mjs` (frame cost) | yes |
| `tools/bench/port-perf.mjs` | the ports' shared frame measurement (below, "Measuring a port") | yes |
| `src/server/ports/minecraft.js`, `minecraft-worlds.js`, `minecraft-lan.js`, `src/ports/minecraft/` | the Minecraft ports' manifest checks, players' names, server status and gateway, the servers' resource packs kept and served, private worlds (their routes, settings, console), worlds opened to LAN; their page (`play.html`, `play.js`, `style.css`) | yes |
| `src/server/ports/supervisor.js` | the lifecycle the ports' server managers share (`tools/goldsrc/server.mjs`, `tools/minecraft/worlds.mjs`): children stopped, ports, idle time, HTTP control, shutdown | yes |
| `tools/minecraft/` | `lock.json` (the web client's pinned release and sources, SHA-256; Mojang's files a build or an install takes — the sounds, language files, fonts, the title screen's panorama, entity models' and biome colours' jars, the 26.3 server of the creative tabs and the use tables — and the game's server jar, SHA-1 / SHA-256), `build.sh`, `dev.sh`, `lib.sh` and `container.sh` (the client built from its sources with `src-patches/`), `dep-patches.mjs`, `renderer-workers.mjs`, `install-engine.mjs`, `sounds.mjs` (the sound pack and the sound map), `lang.mjs` (the game's texts in other languages, put in a release), `entity-models.mjs` with `DumpModelLayers.java` (the game's entity models for the renderer, made at each client build), `biome-colors.mjs` (the renderer's biome colour table), `block-sounds.mjs` with `DumpBlockSounds.java` (the game's block sound types for the client's own sounds), `item-tooltip-data.mjs` with `DumpItemTooltipData.java` (the items' default components and their kin, for the tooltips and the combat components the client acts on: a spear's reach, stab, charge), `StatsRegistry.java` (the statistics' tables), `creative-tabs.mjs` with `DumpCreativeTabs.java` (the creative inventory's tabs), `use-tables.mjs` with `DumpUseTables.java` (what using a block or an item on a block does, and its sounds), `official-server.mjs` (the class path of an official server whose tables a tool reads: the installed one, or a pinned jar fetched and checked), `vanilla-assets.mjs` (the game's files a release serves: fonts, the win screen's texts, the title screen's splashes and edition logo, the pack icon), `panorama.mjs` (the title screen's panorama, put in a release as WebP), `fonts.mjs` (the game's default font made into TrueType, put in a release), `brotli-copies.mjs` (a release's brotli copies, at its install and in dev.sh serve), `minecraft-data.mjs` (the client's minecraft-data with 26.2 and 26.3: build, reports, check), `install-server.mjs`, `worlds.mjs` (private worlds) with `orthros-minecraft@.service`, `check.mjs`, `check-worlds.mjs` and `check-lan.mjs` (browser checks), `squid-check.mjs` (single player, without a browser), `vehicles-check.cjs` (riding, without a browser, on a scratch vanilla server) | yes |
| `data/games/<game>/` | `manifest.json`, its cover (`coverFile`), `base/` (the original files), `versions/<version>/` | no |
| `data/engines/<release>/` | installed engines: `xash3d-web-1.2.2` (browser), `xash3d-web-1.2.2-cs16-15278ca-r2` and `…-arsenal-r12` (the same engine with Counter-Strike modules built from source), `xash3d-dedicated-e0ece3d` (native dedicated server), `revc-web-e312f97-r1` (reVC built from source) and `revc-web-e312f97-plus-r1` (with Orthros' additions), `minecraft-web-client-3.3.0-orthros-r<n>` (the Minecraft web client built from source), `minecraft-sounds-26.1` / `-26.3` (the game's sounds it plays) and `minecraft-server-26.3` (Mojang's server of private worlds; `minecraft-server-26.1.2` before it, the tables read in its classes) | no |
| `data/engines/src/` | upstream checkouts at their pinned commits: `xash3d-fwgs` (builds the dedicated server), `cs16-client` with its submodules (builds the Counter-Strike modules), `webxash3d-fwgs-cstrike` and `hlsdk-portable` (reference for later work), `reVC` (Orthros' fork) with its submodules, `emscripten-4.0.23-cache` (Emscripten's SDL2 and mpg123 ports, for builds without network), `minecraft-web-client-3.3.0.tar.gz` and `minecraft-renderer-0.1.157.tar.gz` (the Minecraft client's and its renderer's sources), `minecraft-data-3.117.0-orthros.2.tgz` (the client's minecraft-data with 26.2 and 26.3, made by `tools/minecraft/minecraft-data.mjs`) | no |

The engines stay out of Git like the games: the repository is public, the engine, wrapper and SDK-derived modules
carry their own licenses (notices below), and the browser game modules were recovered from a deployed build whose
sources no longer exist. `lock.json` and the install scripts reproduce them while their sources remain available;
treat `data/engines/` like `data/games/` (the only copy of the recovered modules).

### Measuring a port

`tools/re3/perf.mjs` and `tools/goldsrc/perf.mjs` share `tools/bench/port-perf.mjs`: the browser's flags for a rendering
mode, a probe in the page before its scripts and its summary — the engine's work a browser frame (from its first
callback to the engine's request for the next), the gaps between frames shown, the WebGL calls a frame by kind with
the synchronous ones apart (getError, checkFramebufferStatus, readPixels, shader and program queries… — each one waits
for the GPU process; `--stacks getError` keeps their callers), the WebGL renderer (the checks print it too) — and a CPU
profile's summary (`--profile`: self time, the longest busy stretches). The page's telemetry and learning posts stay
off the server unless `--report`. Headless Chromium here always renders with SwiftShader: ANGLE's null backend
(`--use-angle=null`) is ignored — the renderer stays SwiftShader's with every flag combination (checked 2026-10-21), so
`--gl null` is refused. `--gl discard` (the default) keeps RASTERIZER_DISCARD on: every call validated and sent, the
vertex work done, no pixel drawn — the closest to the engine's own CPU cost a frame here, an upper bound
(SwiftShader's vertex threads still compete with the page: report the machine's load, several runs). `--gl swiftshader`
draws (the GPU's share on the CPU); `--gl gpu` adds no flag (a machine's own GPU).
The browser (`--channel`, `tools/openmw/perf.mjs` too) is Chromium itself in its new headless mode by default — as the
bench suite and the re3 check run it —; `--channel shell` takes Playwright's lighter headless shell, which measures
otherwise (2026-10-23): it composites the page differently (OpenMW's glide 47 frames a second there, 31 in Chromium and
in the suite), and once a page holds the pointer lock (reVC in the city, GoldSrc in a map) it sends that page about
40,000 synthetic mouse moves a second (zero movement; a trace: 308,583 `PostSynthesizeMouseMove` tasks in 6.5 s), its
browser thread and the page's compositor thread each a whole core — Chromium sends none, nor does any browser.

Where a port's frame goes outside its engine (2026-10-23, headless Chromium, SwiftShader, `--gl discard`): the WebGL
calls' execution in the GPU process. A frame waits for the previous one there; with a GPU process far behind, the time
shows as the browser's frames coming late (Chromium) or as GL calls blocking within the engine's work (the shell).
None of the ports makes a synchronous WebGL call a frame (reVC 0, OpenMW a getError every few seconds; the GPU timer's
`getQueryParameter` / `GPU_DISJOINT_EXT` are answered in the page, 2-3 µs, where a getError after a frame's draws
waits 42 ms here). Ablations: OpenMW standing at Seyda Neen (690 draws a frame, 6,300 calls) 17.7 frames a second,
the engine's work 22.5 ms; its draws made no-ops, 60 frames a second and 11.8 ms — SwiftShader's vertex work (on a
real GPU, 690 draws are a few ms of the GPU process). reVC: its `copyTexSubImage2D` (the colour filter's copy of the
screen, ~2 a frame) made a no-op, 30 frames a second instead of 16 (Chromium), 55 instead of 24 (shell) — a copy from
the `alpha: false` drawing buffer into an RGB texture, which ANGLE converts with a draw (a microbenchmark: two such
copies a frame cost 16.7 ms here, from an `alpha: true` buffer into RGBA nothing): a full-screen pass, a fraction of a
millisecond on a GPU. And reVC's 4x multisampled drawing buffer, which no setting asked for (below, "The engine, built
from source"): a real cost on every GPU, fixed. Canvas sizes: reVC draws at the canvas's CSS size whatever the
device pixel ratio; GoldSrc and OpenMW at device pixels (2560 × 1512 at a ratio of 2 — four times the pixels; OpenMW
caps the buffer at 4 MP and has its scene render scale per tier). The data indicator (`data-meter.js`, a 480 × 90
canvas drawn by a worker 10 times a second while shown) costs nothing measurable. It used to show "Loading…" over
smooth play (reVC driving at 24 frames a second): every read waiting for the network counted (`data-worker.js`
ctrl[6]), the engine's streaming asked ahead (`OrthrosFileReady`) and OpenMW's reads in the background (`readable`)
too. Now only the reads an engine waits for count (2026-10-23, `data-client.js` holdCheck): a synchronous one, and an
asynchronous one (JSPI `ensure`) when the engine has not gone on by the page's next task — an engine that suspends on
its read gives the page its turn having called nothing more, one that asked ahead reads, asks or shows its frame first
(`GameData.progress()`, the re3 page at each frame) —; a load of many short waits counts all along. Measured
(`tools/re3/perf.mjs` and `tools/openmw/perf.mjs` now report `meter`: the seconds it was shown, those the reads waited,
screenshots; `--net-after KB/s`: Chrome's link slowed from the measure on), rasterizer discarded, headless Chromium:
reVC driving (`--car GETTHEREFAST`, start at 3000 KB/s, 90 s driven at 300 KB/s) — shown 23.3 s at 28.5 frames a
second before (19.5 s of reads "waiting" while the engine stood 6.8 s), 0 s at 27.7 after; Morrowind's glide
(`--glide 1,0,600`, 60 s at 300 KB/s) — 22.8 s before, 6.8 s after (the page's synchronous reads held it 5.4 s);
Orthros Edition at 3000 KB/s: its start (the engine waits ~95 % of the time in reads of ~65 ms) and its free mode's
load shown, the menu and the walk not; the Win32 page (its own net status, `worker.js` netInfo, shown over the game only once its
frames stop 3 s) says it waits only at 0-15 frames a second (Vice City's loads), never over its menu at 60 or its game at 30.

On a player's machine (the owner's: a real GPU, Windows), the ports are measured by the **bench suite**
(`/?benchsuite=all`, docs/real-machine-bench.md "The bench suite"), every game in a row from one link, no Playwright:
the port's page opens in a frame of the Orthros page, `src/web/page-meter.js` measures its frames from outside it
(the same frame accounting, GPU timer and records as the Windows games'), `src/web/dom-input.js` gives it its
scenario's keys and clicks as DOM events, and its console (GoldSrc: `portSession.command`) or debug teleport (OpenMW:
`window.orthrosBenchHooks`, set by `src/ports/openmw/frame-meter.js` under `?benchrun=`) through hooks. The ports'
benches are in `tools/scenarios/bench/` (`revc-drive`, `morrowind-glide`, `halflife-c1a0`, `cs-bots`).

## Manifest

```json
{
  "schemaVersion": 1, "id": "half-life", "name": "Half-Life", "defaultVersion": "half-life-original-en",
  "defaults": { "runtime": "goldsrc", "coverFile": "cover.svg" },
  "versions": [{
    "id": "half-life-original-en", "dir": "original-en", "version": "Original · English", "languages": ["en"],
    "goldsrc": {
      "engine": "xash3d-web-1.2.2", "gameDir": "valve",
      "modules": { "client": "halflife/valve/cl_dlls/client_emscripten_wasm32.wasm",
                   "server": "halflife/valve/dlls/hl_emscripten_wasm32.wasm", "menu": "engine/libmenu.wasm" },
      "solo": { "map": "c0a0" },
      "multiplayer": { "server": "xash3d-dedicated-e0ece3d", "port": 28015, "map": "crossfire", "maxPlayers": 16 }
    }
  }]
}
```

The contract is in `game-manifest.schema.json`. A version offers `solo`, `multiplayer` or both. `coverFile` is an
image beside `manifest.json`, for games whose own files hold none a browser displays. The base/version overlay is the
same as for Windows games: version files replace same-named base files, whatever their case. Optional fields:

- `requires` (on the version, without `mount`): other ports' versions whose files lie beneath this version's own, in
  order — a game over another's files, as the two Counter-Strike games below over `counter-strike`'s, without a copy.
  In the page's tree, the files served and the dedicated server's linked tree alike (`gameLayers`, game-files.js).
- `goldsrc.extras`: the release's archives mounted in the game folder (`engine/valve/extras.pk3` by default, the page
  only); declared, the dedicated server gets them too (linked into its game folder). The page fetches each whole
  before the engine starts (the engine reads every member's header at the mount): only the engine's own archive belongs
  there. The files Orthros builds for a game are the release's `gamefiles/` instead ("The release's own game files",
  below), never named here.
- `goldsrc.solo.commands` / `goldsrc.multiplayer.commands`: console commands before the map, one per entry (the page;
  `+command` arguments of the dedicated server) — `maxplayers 10` and `deathmatch 1` make a solo game a listen server
  with Counter-Strike's round rules and bots (with one player the game installs its training rules: no team, no bot).
- `multiplayer.gameLibrary`: a native game library in the `engine` release that the dedicated server loads instead of
  the one the game's `liblist.gam` names (`-dll`): the server side of modules built from source.

The page starts the engine with `-dll` set to the name the engine's wrapper preloads the server module under
(`DEFAULT_SERVER_LIBRARY` of its `constants.js`): the engine otherwise opens the library the game's `liblist.gam` names
(`dlls/cs_emscripten_wasm32.wasm` for Counter-Strike), finds no such module and runs no local server — what kept
Counter-Strike at its title screen in single player, whichever server module.

## The page

`src/ports/goldsrc/play.html` has the frame of every Orthros game page (`src/web/shell.js`, docs/game-frame.md):
the header (game, mouse captured or free, saves, frame rate, the online games, settings, full screen, back to the
games) and the loading screen over the game's blurred cover — who plays (the Orthros account, or a warning), the
online games, the start's steps (engine, game files, the game's first images) with their progress, and tips. The game
starts at once.

- **The game's own main menu.** No mode to choose before the start: the engine starts on the game's menu, where the
  player picks single player (Half-Life's new game; Counter-Strike's multiplayer, create game) or multiplayer. The
  manifest's `solo.commands` run at the start (bots, game settings): a game the menu creates gets them; `solo.map` is
  only `check.mjs`'s. The player's name in the game is the Orthros account's (a player not signed in is `GuestNNN`,
  without multiplayer).
- **Orthros' server in the LAN games.** With `multiplayer` and a signed-in player (the server refuses the relay and
  room creation otherwise), the page opens the relay (`/api/udp/<manifest>`) as the engine starts and sends it every
  packet the engine sends, whatever its address: the menu's LAN search (a broadcast)
  reaches the version's dedicated server, whose answer comes as `127.0.0.1:8080` and lists it, with its map and players;
  joining it connects there. The server closes an idle relay after two minutes: the next packet opens a new one.

- **The game fills the window** under the header (the whole screen in full screen). SDL sizes the game's screen to the
  canvas' size on the page: the game renders at the size it is shown, without bars, whatever the window's shape, and a
  mouse position maps one to one. The page tells SDL when that size changes without the window's (the header hidden).
- **The mouse.** The engine captures it itself when the game takes it (SDL's relative mode: pointer lock at the next
  input event) and frees it in its menus and console, where its cursor shows (the canvas' CSS cursor). A click on the
  game captures it again only while the game wants it (after Esc released it in the game), never in a menu — the page
  used to lock it at every click, which left the menus without a cursor. Full screen captures it at once in the game.
  (Emscripten gives SDL positions relative to the canvas already: the page must not shift them — a version that did put
  clicks 44 pixels above the cursor, outside full screen.)
- **Large screens.** The engine's `hud_scale` (read at its start: the width of a virtual screen the HUD is drawn on) is
  set from the largest size the game takes (the screen's, full screen): none up to about 1920 × 1080, then by half steps, 1.5 at 2560 × 1440 and 2.5 at
  3840 × 2160 — the HUD, its texts and the mods' menus keep their size instead of shrinking.
- **Telemetry.** A few reports a session to `/api/telemetry` (`port: "goldsrc"`, `event`: `start`, `error` — a page
  error or an unhandled rejection —, `crash` with the end of the engine's log, `end` with the frame rate). After a crash
  the profile is saved and "Restart the game" reloads the page (an engine that stopped cannot start again in it).- **The frame rate** counts the engine's main loop iterations that drew (`postMainLoop`, draw calls seen).
- **The renderer's error checks** (`gl_check_errors`, on by default in the engine) are off unless `?debug`: the
  renderer called `glGetError` after its passes (10 a frame in Half-Life and Counter-Strike) and after each texture
  upload, and each one waits for the browser's GPU process (71-77 µs on an idle context here; on a real GPU, the CPU and
  GPU stop working in parallel). Measured (2026-10-21, `tools/goldsrc/perf.mjs --gl discard`, Half Strike de_dust2 with
  bots, walking, 20 s, three runs each, medians, machine load 18-33): the engine's work a frame 8.5 → 4.9 ms (p90 12.2
  → 7.7, p99 25.3 → 17.9), synchronous calls 10 → 0 a frame.
- **The world from buffers** (`gl_vbo 1`, off by default in the engine, "known to be glitchy" upstream; `?vbo=0` or a
  manifest's commands turn it off): without it the renderer's GLES shim sends the world a polygon at a time — its own
  buffer upload, attribute setup and vertex array switch each time, about 15 WebGL calls a draw. With it the map's
  surfaces go to buffers once at its load. Measured the same way (three runs each, medians, load 15-33): draws a frame
  718 → 86, WebGL calls 10,439 → 1,876, the engine's work a frame 4.9 → 1.7 ms (p90 7.7 → 2.7, p99 17.9 → 4.5); drawn
  by SwiftShader, the same view 19 → 55 frames a second. Checked on screenshots (SwiftShader, with and without): de_dust2,
  the same view with bullet decals — identical; Half-Life c1a0 (lightmaps, see-through grates, models; the tram's view
  turned differently) — the same rendering. Dynamic lights over the world were not compared on purpose.
  (Measured too, not changed: `getParameter` after each vertex array switch in Emscripten's glue, 70 ns; a buffer
  upload 0.6 µs either way — a rebuilt shim streaming into one buffer would win little once the world is in buffers.)
- **The menu module.** Counter-Strike's manifests name none: the engine's (`engine/libmenu.wasm`) shows the game's own
  title screens and takes the mouse; cs16-client's `mainui_cpp` (still built, `modules.builds`) wants the images of its
  `cs16client-extras` package and gets no mouse position from this engine.
- "Back to the games" writes the game's settings, saves the profile here and on the account once the player confirmed;
  the engine is not asked to quit (this release's quit can stop on a double free of its own; the page goes anyway).

## Server routes

- `/api/manifests`: every version, with `runtime`; a port also has `launchUrl` and `modes`, and is `available` only
  when its files, its engine release and the modules it names are installed. The home starts a port by opening its
  `launchUrl` (`src/web/main.js`); the Windows pre-download row is for `win32` versions only.
- `/ports/goldsrc/<manifest>/`, `/ports/re3/<manifest>/`: the port's page.
- `/engines/<release>/<path>`: engine files, only of releases a manifest names, cached as immutable. Pages and the
  home's Prepare are given the content addresses below instead; these keep answering for pages already open.
- `/engines/_c/<sha256>/<name>`: an engine file by its content (next section), immutable, brotli sibling as above;
  `/engines/_c/<tree sha256>/<path>`: a member of a module graph's tree; `/engines/_c/<sha256>/lean<n>/openmw.data`:
  OpenMW's lean package (docs/openmw.md).
- `/gamez/<manifest>/...?r=<start>-<end>`: the game's files, compressed when that saves bytes, as for Windows games
  (see "Streamed files" below). Native binaries (`.exe`, `.dll`, `.so`) are not part of the engine's tree.
- `/api/prefetch/<manifest>`: GET the learned list (files and pieces in the order sessions first read them); POST
  `{ session, reads: [[path, start, end, t]] }`, the reads a page served, `t` in ms since its engine started.
- `/api/udp/<manifest>` (WebSocket): the multiplayer relay. Each player gets one UDP socket to the version's dedicated
  server on `127.0.0.1:<multiplayer.port>`, never another destination; same-origin pages only, 64 players at once,
  idle connections closed after two minutes. With `?rooms` (the page's): one socket per room, each message carrying
  its room in its first byte (255: every room — the game's LAN search). A page that goes (tab closed, reload, back to
  the games) first runs the engine's `disconnect` while the relay is open, so the server drops the player at once
  (2026-10-23): before, it kept it until its timeout (a minute), and the same account back meanwhile played as
  `name (1)` beside its still body — what made the multiplayer check's last step miss player one's score.
- `/api/rooms/<manifest>`: the lobby. GET: the version's games (its permanent server and the rooms players created:
  name, map, players with the bots, humans, size, bots), the maps and the limits, from its server manager, with the
  manifest's options (without their commands) and map groups (`multiplayer.mapGroups`). POST
  `{ name, map, maxPlayers, bots }`: a room created (the page's origin; one creation in flight per address, 30 a minute in all), answered once its
  server answers, with the room's secret `key`. `DELETE /api/rooms/<manifest>/<index>` `{ key }` (the page's origin):
  that room closed — its server stopped, its players back to the menu; room 0 never. The lobby keeps the keys of the
  rooms its browser created (`localStorage`, `orthros-rooms:<manifest>`) and shows those a Close button.

### Engine files by content (2026-10-27)

Engine releases come often and change one or two files (Arsenal r2 → r12, OpenMW r1 → r11, reVC r1 → r3), and a
release-keyed URL made every file new to the browser's HTTP cache and to Prepare's. One shared mechanism,
`src/server/engine-content.js`, gives every runtime's engine files an address by their content, so that a player coming
back after a release fetches only the files whose bytes changed. The rules:

- **The sha256.** A file's address is the sha256 of its bytes as the server reads them: hashed once per file, size and
  mtime, in the background, one file at a time, its release URL given meanwhile (the installed releases' page files,
  about 500 MB, are hashed in seconds after a start). What `release.json` says — `files` as `[{ path, sha256, bytes }]`
  (Xash3D) or `{ path: sha256 }` (re3), OpenMW's `engineFiles` `{ basename: sha256 }` — is only checked against it, a
  mismatch logged: a release copied from another and then one file replaced while keeping an old mtime (`cp -p`,
  `rsync -a`, a restore) must not put its bytes, immutable for a year in browsers, under the address of the other
  release's file (or the reverse). All 727 declared sha256s of the installed releases matched their files (checked
  2026-10-27). OpenMW's lean package (openmw-lean.js) is keyed by the same hash of `openmw.data`, through the same
  `engineContent` instance (one hashing, one rule).
- **Files.** `/engines/_c/<sha256>/<name>` (`name`: the file's name in its release). The same bytes in two releases
  have one address. The route serves only a file indexed from a release a manifest names, under its own name, while
  its size and mtime are still those hashed (checked at each request: a file changed since is out of the index), with
  its release's `.br` sibling as `sendEngineFile` does. An address not indexed yet (a release installed since, or a
  server just restarted: addresses the previous process gave a page or a Prepare) indexes every manifest's engine again
  (at most every 5 s, and once after each hashing it waited for: a tree is known once all its members are hashed), and
  waits for the hashing running (up to 60 s) before it answers or 404s.
- **Module graphs are trees.** Scripts that import their siblings by relative paths (Xash3D's `engine/`: `index.js` →
  `./xash3d.js` → `./generated/xash.js`, `../utils/index.js`…) cannot each sit under their own sha256. Every script under
  the graph's directory (`GOLDSRC_MODULE_TREE`, listed or not — a module the graph imports is in it) forms one tree,
  `/engines/_c/<tree sha256>/<path in the tree>`, its sha256 made of its members' paths and sha256s: the graph keeps its
  address while no script changes, and its relative imports resolve inside it. A tree with a member not hashed yet is
  given under its release.
- **One map for the page and for Prepare.** The server's `engineUrlsOf(manifest)` (from `portEngine`: the runtime's
  files a page may load — `goldsrcPageFiles` with every language's archives, `re3EngineFiles`, `openmwEngineFiles`) is
  what `/api/manifest/<name>` gives the page as `engineUrls` `{ release path: URL }` and what `engineOf` lists for the
  home (`launch.engineFiles`, Prepare's files). The pages take an engine file's address through one helper,
  `engineUrls(config, release)` in `src/ports/port-files.js` (its content URL, else its release URL): GoldSrc's module
  import, `libraries` (the loader's `filesMap`) and extras; re3's module import and `locateFile` (its WebAssembly).
  OpenMW's page is the release's own HTML: `withEngineUrls` (openmw.js) gives `openmw.js` (its script, and the pthread
  workers it starts from its own address), `openmw.wasm` and `openmw.data` through `Module.locateFile` (the lean package
  first, `withLeanPackage`). Emscripten's own sibling URLs all go through those (`locateFile`, `filesMap`); a file
  without a content URL resolves as before.
- **Prepare.** The download worker takes any `/engines/` URL; its `only-if-cached` check finds a file kept from an
  earlier release under the same address, so a stale Prepare (its `engineFiles` no longer the card's: `launchStatus`)
  fetches again only the changed files.
- re3's `gamefiles/` (the engine's own game files) are game data, not engine files: they go through the game data
  system (`/gamez`, the OPFS store), keyed by the version's paths.

Measured (2026-10-27). For each runtime a new persistent Chromium profile booted the game once on the original release,
then the same profile booted it again on the next release. Both runs used the same code tree's server: main `a9aae1b`
for the "before" column, this change for the "after" column. Everything went through `tools/dev/net-proxy.mjs` at 1.8 MB/s
with a 90 ms round trip, on copies of the learned state and the br-cache. Each case ran twice, with identical bytes
both times. The table gives the `/engines` bytes on the wire for the second boot:

| Release change | Before | After | Requests after |
|---|---|---|---|
| Arsenal r11 → r12 (real releases: the server and client wasm changed) | 15.05 MB (19 files) | 0.61 MB | 2 |
| reVC r3 → a copy with `revc.mjs` changed | 1.07 MB | 0.050 MB | 1 |
| OpenMW r11 → a copy with `openmw.js` changed | 5.70 MB (js + wasm) | 0.069 MB | 1 |

- **Saved per returning player:** 14.4 MB for Arsenal (about 8 s at 1.8 MB/s, about 170 s at 85 KB/s), 1.02 MB for
  reVC, and 5.63 MB for OpenMW. OpenMW's lean package was already content-addressed before this change.
- **First boot:** the same with and without the change (Arsenal 15.04 MB, reVC 1.07 MB, OpenMW 13.55 MB with its lean
  package).
- **Requests:** every engine request this change's pages made was a content URL, including OpenMW's pthread workers,
  which load from the same `openmw.js` address.
- **Browser checks:** all three passed against a server of this change: `tools/goldsrc/check.mjs half-life-original-en solo`,
  `tools/re3/check.mjs vice-city-revc --new-game` (on the changed copy) and `tools/openmw/check.mjs morrowind-goty-en`
  (on the changed copy).
- **Not measured:** Prepare's Cache Storage path, which was not exercised in a browser; real players' links.

## Streamed files

The page does not download a game before starting it: its files are the game data every Orthros game reads
(CLAUDE.md "Standardization", docs/slow-network.md) — `src/ports/port-files.js` opens it (`src/vfs/data-client.js`)
at the page's start, beside the engine's download (`openPortData`; docs/slow-network.md "Opened early"), and mounts the
version's tree in the engine's file system (`src/vfs/emscripten-files.js`: names and sizes at once, a
file's bytes at its first read). The bytes come from the data worker (`src/vfs/data-worker.js`), the Windows games'
reader in a worker of its own: the server's compressed ranges (`/gamez`), the link's measure and its regimes, the
browser's OPFS block store (`orthros-files-<manifest>`, the same the home screen's whole download fills), the learned
order fetched ahead from the game's position.

- **Startup set.** The server's learned order (`/api/prefetch`): what earlier sessions read before their game was
  playable (the page marks it where its loading screen hides, `GameData.mark('playable')`; docs/slow-network.md
  "Playable after"), else up to its first pause of 2 s — loaded before the engine starts. The home card says its size
  and time at the visitor's link, and "Prepare" downloads it ahead.
- **The rest in the background.** Once the engine runs: the learned order from the game's position, then what the
  reader's policies add (blocks around a miss, a file read in order ahead of its reader).
- **Reads not there yet.** A read of bytes not in the page suspends the engine (JSPI — re3; OpenMW from orthros-r19,
  after waiting a few ms on the page's thread first — 10 ms, in its loads only: `GameData.soon`, docs/openmw-history.md
  "Waits that yield to the browser"; GoldSrc from 2026-11-18, the same 10 ms first, in its main loop's frames: its
  prebuilt engine linked by the page, below "Reads that suspend GoldSrc's engine"), or waits for the worker on shared
  memory where the engine cannot suspend (the page's thread waits — GoldSrc's start, its `main()`); the worker
  answers with what was asked and as much of the file as it has here already — an image (a texture) to its end at its
  first missing piece where the page asks for it (OpenMW's: `wholeLoads`; docs/slow-network.md "A whole image at its
  first missing piece").
- **Learning.** The worker reports the pieces the engine used (path, range, time since its start) to `/api/prefetch`.
- **Phases: a map's reads together.** A page whose engine has phases of its own tells them (`GameData.phase(name)`;
  GoldSrc: each map's load — an open of `maps/<map>.bsp` that reads half the file or more, `phaseOnRead` in
  `src/vfs/emscripten-files.js`; a menu listing maps reads less). The reports carry the session's phases with their
  start; the server keeps, for each block read first in a phase, its time from that phase's start, and each phase's
  usual start (the median of its sessions' starts, `phases-<manifest>.json`). The learned order then lists each phase's
  blocks together, in the order its load reads them, the phases in the order they usually come (server.js
  `prefetchList`): a session that enters a map finds that map's reads next in the list (fetched ahead from there, as
  any position in it), and the background loading goes on with the map that usually comes next — whatever the pace
  of the sessions that taught it (a player who loads a late save at once no longer puts that map's reads among the
  first map's). Blocks learned without a phase keep their time since the session's start, and so does a block some
  session read before any phase (a menu's read is not moved to a map's load). Clients' phases are bounded: 64 per
  report, 256 per version (a new one past that is not counted), 16 per learned block; a session made by a report of
  phases only is evicted like a reading one.
- **Light copies.** On a link that is not fast, a large texture's load reads its light copy first (the texture
  without its finest levels), the file itself following in the background for its next load (docs/slow-network.md
  "Light copies"; `lightCopies: false` in a version turns them off).
- **Earlier copies.** The IndexedDB copy an earlier page kept (`content`) is handed to the block store at the next
  start, then removed.
- **What the player sees.** Every game's indicators (`src/web/data-meter.js`, `shell.setData`): over the page,
  "Loading the game data" with the MB received, the rate, the step's percentage when the learned order tells its size —
  drawn by a worker, so it moves while the page's thread waits (GoldSrc's start) and shows once the engine's reads have
  waited 1.5 s (the page goes on painting while the engine is suspended) —; in the header, a pill while the learned order or the whole game loads in
  the background. The home screen's "download first" and the settings' offline copy (`offlineCopy`, kept in this
  browser for every game) fill the same store.

### Map loads (2026-10-22)

`tools/goldsrc/maps.mjs <manifest> --steps "wait 5,map c1a0,wait 20,changelevel c1a0d,wait 10" [--net KB/s]`: a new
browser, its page as a visitor, each step in turn (a console command, or time spent in the map); a map's load is
timed from its command to the first frame of a steady run (20 frames each within 250 ms of the one before), with the
game data's waits meanwhile (count, ms, MB), the map file's own (`bspWaits`) and the MB loaded in the background (by
producer: `bgByMB`). `--report` teaches the server (its learned order); `--report --no-phases` teaches it without the
session's phases, by time only. `--proxy <rate>:<rtt>` (e.g. `8m:85`, 2026-10-28): the page behind the player's-link
proxy (`tools/dev/net-proxy.mjs`: HTTP/2 on one connection, as the production front) in front of `--url` instead of
Chrome's emulation (which keeps HTTP/1.1's six connections a host), its self-signed key trusted; each load's window of
the proxy's log in its line (`proxy`: the game's own requests, the ahead / announced / background bytes) and the run's
summary (`proxySummary`). `--spki <key>` / `--insecure`: an https `--url` behind a proxy started elsewhere.

Half-Life (`half-life-original-en`), Chrome's network emulation with a 40 ms round trip, a scratch server, load 25-80:

| | `map c1a0` | `changelevel c1a0d` |
|---|---|---|
| no network limit (the teacher) | 1.1-1.2 s, 434 waits (0.7 s), 25 MB | 0.8 s, 50 waits (0.3 s), 6 MB |
| 8 MB/s, the learned order of the live server (2026-10-22: no phases yet) | 3.3, 3.4 s, 435 waits (2.9-3.0 s) | 2.9, 3.0 s, 50 waits (2.0 s) |
| 8 MB/s, after one teaching session (its pace) | 0.9, 2.1 s, 432 waits (0.4-1.5 s) | 0.6, 0.55 s, 51 waits (0.1 s) |
| 8 MB/s, a slower teacher (60 s in c1a0), with phases | 0.9, 1.8 s | 0.6, 0.5 s |
| 8 MB/s, the same slower teacher, by time only | 1.8, 1.1 s | 0.6, 1.1 s |
| 1 MB/s, the live server's order | 13.9 s, 453 waits (13.4 s), 20 MB | 10.8 s, 60 waits (6.2 s), 7 MB |

At 8 MB/s a map whose reads are not ahead of the engine costs the link's round trip per wait (c1a0d: 50 waits, 2 s of
the 3); taught, its reads come before the engine asks (the background loading goes on through the map's reads during
the time in the previous map). With one teacher the phases and the time order put the same blocks first (the
difference above is the run-to-run spread); phases matter when the sessions that teach differ in pace — the live
server's order, made of sessions that wait in the menu or load a save at once, did not have c1a0's reads ahead of a
player who starts it after 5 s. At 1 MB/s c1a0 is the link's own time (20 MB to read, the background loading
beside): nothing to win there but bytes.

### Map loads announced (2026-10-27)

The engine reads its files synchronously and one at a time: each piece of a map's load that is not in the page yet is a
round trip with the page's thread held (`GameData.fetchSync`), and the learned order only fetches ahead during a load
whose position it follows (a map that no session has taught gets none of it). The map's file says much of what the load
reads next, so the page reads it (`src/ports/goldsrc/bsp-reads.js`, `announceMapLoads`, hooked on the mounted files
beside `phaseOnRead`) and announces those reads, which the data worker fetches in parallel (`GameData.want`,
`HttpBackend.wantList`). The engine's own reads join those requests.

- **When.** An open of `maps/<map>.bsp` that has read at least half the file is a load; a map listing, which reads only
  the header and the entities, is not. After the read that brings the header (BSP v30) and the entity and texture lumps
  into the page (`GameData.peek`: nothing fetched), the lumps are parsed once per open. Lumps 0 and 1 are swapped in
  some maps; the one that reads as text starting with `{` is the entities.
- **What, only what the load certainly reads:**
  - every texture the texture lump names, as the lump of the WAD the engine finds it in. The search covers the
    worldspawn's `wad` list (base names that the game has) from its end, as the engine does. Each WAD's directory is
    parsed as the engine reads it (the hook on the `.wad` nodes: at the mount, at its start, while those pieces are
    certainly in the page — a long session evicts them later); a WAD whose directory was never parsed is skipped. A
    texture whose pixels the map holds is read from the map unless the engine's `r_wadtextures` is set
    (`Mod_LoadTextureData`, mod_bmodel.c: the WAD list first then; the cvar defaults to 0 and is a game's config choice —
    Half-Life's `config.cfg` sets it, Counter-Strike's do not): announced from a WAD only then. This engine build
    answers no console query (its console output never reaches the page: `Xash3D.getCVar` times out), so the page takes
    the value the configuration the engine reads sets: the last `r_wadtextures` statement of the `.cfg` / `.rc` files as
    the engine reads them (`FS.read` watched in play.js; `configSetting`), of the language's arguments and of the
    commands the page runs; none: 0, the external textures only. (Half-Life's campaign maps embed all their textures, and with its setting their
    loads' learned reads are lumps of halflife.wad — c0a0: 98 of 104 predicted pieces among the learned ones; de_aztec
    embeds all 48 of its own, read from the map: about 1 MB that announcing them from the WADs would waste.)
  - the sky: `skyname` → `gfx/env/<name><rt|bk|lf|ft|up|dn>`, `.tga` or else `.bmp`. With no `skyname` key nothing is
    announced: the engine keeps its last sky.
  - the entities' files: a `model` key's `.mdl` / `.spr` (not a brush model `*n`), and an `ambient_generic`'s
    `message` sound under `sound/` (not a `!sentence`).
  - files beside the map: `overviews/<map>.txt` with its `.bmp` / `.tga`, when the game has them; `maps/graphs/<map>.nod`
    only when the page certainly runs the map's server (only the server's game module reads node graphs): no remote
    server joined through the relay this session (`Relay.joined`, set at the engine's connectionless `connect` through
    it — a signed-out player cannot join one).
  - the entries of `maps/<map>.res`, when there is one, of those kinds (`.wad` and `.bsp` lines aside), as a second list
    (label `res:<map>`). The engine never reads this file: at the load's announce (never at a listing) it is announced
    and fetched in the background (`GameData.ensure` — the announced request joined, so not learned as a read; read with
    `peek`, so never reported as used), and its entries announced once it is here; the page's thread never waits for it.
  - Files are looked up as the engine's search order finds them: the game's folder first, then the others it mounts,
    with a language's folder where it goes (`languageFiles`). Nothing the page already holds is announced.
- **How.** `GameData.want(entries, { label: 'textures:<map>', wait: false })`:
  - The list is posted at once (the page's thread does not yield before the engine's next reads) and carries no batch
    number, so `wantWait` never waits for it. The worker counts it in ctrl[13] and ctrl[14] only.
  - The worker passes `wait: false` on to `HttpBackend.wantList`: no `NetLink.wait` of its own (the engine's reads
    during the load make the link's silence) and the learned read-ahead not paused (`wantLoose`, not `wantLists`): the
    list holds files the load reads late too (the client's models and sounds), and on a taught map the order's next
    entries — the reads the map's file cannot predict, the game module's precaches — go meanwhile instead of a round trip
    each. It still counts as a load under way (`loadUnderWay`: the light copies' upgrades wait). On an HTTP/1.x origin
    (a local server; `NetLink.h1`) its units are 4 in flight at most (`WANT_REQUESTS_H1_LOOSE`), not 32: the browser
    runs six requests to the host at once, the others queued in their order, and 32 announced units held the engine's
    own reads and the learned read-ahead behind them — a taught map was slower with the announce (below).
  - A WAD lump is a range past the archive's start, so it is announced as what the archive's current load reads (`h.as`,
    `nextPick` with a position): the light copy on a thin link. A WAD's light copy keeps the file's size and offsets
    (`sameLayout`), so it is announced by range, not whole. The choice is pinned in case the engine opens the archive
    again.
- **Rules.**
  - Announce only what the load certainly reads: its requests are urgent and `forLoad`, so a wrong guess takes the
    link from the load's own reads.
  - No game's names, only the engine's formats and folders.
  - One WAD3 reader, shared with the server's light copies (`src/vfs/wad3.js`).
  - `?mapreads=0` turns it off to compare (`maps.mjs --query mapreads=0`).

Read-only check against the live learned order (2026-10-27, `textures:` sets of the real maps): HL c0a0 82 entries
1.9 MB, c1a0 178 / 1.9 MB, c1a0d 208 / 2.0 MB; Arsenal de_dust 38 / 3.2 MB, cs_office 124 / 3.4 MB, cs_italy 118 /
5.2 MB (all of its pieces among that map's learned reads), de_chateau 144 / 9.7 MB, cs_assault 191 / 4.7 MB, de_aztec 62
/ 5.2 MB.

Measured (2026-10-27, `maps.mjs` through Chrome's network emulation at 85 ms — not `net-proxy.mjs`, not 85 KB/s —,
two sessions each on a scratch server with a copy of the learned directory and a copy of the unit cache, `--query
mapreads=0` as the reference, the machine's load 12-60; c1a0 is a taught map, c1a0d, de_aztec and cs_assault are not),
load seconds on / off, medians in brackets:
- Half-Life, 1.8 MB/s: c1a0 8.6, 6.8, 7.8, 6.4 / 15.0, 14.8, 14.3, 16.7 [7.3 / 14.9]; changelevel c1a0d 5.8, 5.9, 5.6,
  5.8 / 6.1, 6.1, 6.1, 4.4 [5.8 / 6.1] (waits 3.5-3.8 s / 3.9-4.1 s).
- Half-Life, 8 MB/s: c1a0 5.2, 4.2, 4.1, 5.3, 5.4, 5.0, 6.4, 5.6 / 5.0, 4.3, 2.5, 4.3, 2.8, 5.5, 3.8, 3.7 [5.25 / 4.0]
  — **the taught map is slower with the announce** (the same 433 waits, each longer: 4.4-5.8 s of waits against
  2.4-4.9 s; its 148-174 announced pieces, urgent, share the link with the learned order's next ones); c1a0d 4.0, 3.9,
  4.1, 4.0, 4.0, 3.8, 4.0, 4.0 / 4.8, 4.9, 5.1, 4.9, 4.9, 4.8, 4.8, 4.9 [4.0 / 4.9].
- Arsenal, 1.8 MB/s: de_aztec (the first map, 737 waits mostly the game's start) 34.0, 33.7, 30.3, 30.9 / 34.4, 34.4,
  44.5, 33.5 [32.3 / 34.4] — its 48 textures are its own, read from the map with Counter-Strike's r_wadtextures 0: 17
  reads announced, none from a WAD; cs_assault 6.5, 6.1, 5.4, 6.4 / 17.5, 17.1, 21.0, 17.3 [6.3 / 17.4].
- Arsenal, 8 MB/s: de_aztec 18.4, 15.4 / 19.9, 25.0; cs_assault 1.3, 1.9 / 2.8, 7.3.
Verdict then: a gain on maps no session taught and on the taught c1a0 at 1.8 MB/s, a loss on the taught c1a0 at 8 MB/s.
Its cause, traced (request starts, first bytes and ends in the data worker beside each engine wait, on vs off): the
scratch server is HTTP/1.1, where Chrome runs six requests to the host at once and queues the rest in their order; the
32 announced units, urgent, filled that queue, and every request's first byte — the engine's own reads, the learned
read-ahead — came 400-690 ms after it started instead of 90 (one WAD read waited 1 s for its block instead of 0.25-0.45 s,
and the read-ahead fell behind the model and sound precaches that follow: about 35 more round-trip waits). Fixed with
the units of a `wait: false` list 4 at most in flight on an HTTP/1.x origin (`NetLink.h1`, `WANT_REQUESTS_H1_LOOSE`).
Measured again (same method, same day, a new copy of the learned directory and of the unit cache, machine load 8-24,
the sides alternated), load seconds on / off, medians in brackets:
- Half-Life, 8 MB/s, 8 runs a side: c1a0 3.9, 6.5, 3.0, 4.5, 5.2, 5.0, 4.7, 3.0 / 5.4, 2.0, 2.4, 5.5, 5.7, 10.9, 5.2,
  5.3 [4.6 / 5.4] (engine waits [3.5 / 4.6] s; the off side is bimodal, 2.0-2.4 or 5.2-5.7 s — not traced, likely where the
  background pass stands when the load starts; the 10.9 s run waited 2.3 s only — a stalled renderer, not the network); c1a0d 4.2,
  4.4, 4.1, 4.1, 4.0, 6.3, 4.0, 4.0 / 5.0, 4.9, 4.9, 4.8, 4.5, 4.9, 4.8, 4.6 [4.1 / 4.85].
- Half-Life, 1.8 MB/s: c1a0 6.8, 7.2 / 16.9, 15.3; c1a0d 6.1, 6.0 / 4.4, 6.1.
- Arsenal, 1.8 MB/s, `wait 5,map cs_assault` (the first map: its load includes the game's start, 825-828 waits — not
  comparable with the de_aztec → cs_assault runs above): 37.7, 35.9 / 45.4, 47.3.
Verdict: the taught map is no slower (faster within the noise at 8 MB/s), the gains on untaught maps and at 1.8 MB/s
kept. Over HTTP/2 (the production front, `tools/dev/net-proxy.mjs`) not measured.
Over HTTP/2 (2026-10-28, `maps.mjs --proxy 8m:85`, main 5aa05be, a scratch server on copies of the learned directory
and the unit cache, frozen, sides alternated): Half-Life c1a0 4.7, 3.3 s (431 waits, 4.2, 2.7 s), c1a0d 4.0, 3.9 s
(50 waits); Half Strike's first map (`wait 5,map de_dust2`) 15.4, 17.2 s (814 waits, 13.8-15.5 s — round trips:
docs/slow-network.md "Read-ahead by the link's bandwidth-delay product"). After it (the learned order's blocks
registered as on their way, the read-ahead by the bandwidth-delay product): c1a0 2.6, 2.4 s (2.2, 2.0 s of waits),
c1a0d 4.0, 3.8 (unchanged), Half Strike's first map 4.4, 3.9 s (2.9, 2.1 s of waits); at 3.5 MB/s 30.4 → 8.8 s (one run
a side); at 1.8 MB/s within the noise (c1a0 5.1, 5.7 / 4.9, 6.9; cs_assault 35.4, 33.1 / 33.0, 33.0).
No light copy of a map (.bsp) although its texture lump is WAD3's miptex: the engine checksums the map's lumps in
multiplayer (Xash3D `CRC32_MapFile`) and disconnects a client whose map differs from its server's (docs/slow-network.md,
light copies).
`check.mjs` half-life-original-en solo, counter-strike-hl-arsenal-en solo (`--guest --no-save`) and multiplayer
(`--join-keys "{n},1"`) pass on this code (2026-10-28, a scratch server; the multiplayer check's first run failed at its
last step, player one's suicide scored 0 — the dedicated server's case the check describes, a player without a team —,
its second passed).

### Reads that suspend GoldSrc's engine (2026-11-18)

The engine (`xash.wasm` of `xash3d-web-1.2.2`, a prebuilt third-party binary, unchanged — every GoldSrc release here
has the same one) was not built with JSPI: each read of bytes not in the page held the page's thread until they came
(`GameData.fetchSync`), the header, the lobby, the mouse frozen through a map's load — a player's Half Strike session
(telemetry of 2026-11-02) had a 14.6 s frame, 13.7 s of it data waits. The page now links the engine itself
(`Module.instantiateWasm`, `src/vfs/emscripten-suspend.js` — any Emscripten engine built without JSPI):
- a **frame** runs under `WebAssembly.promising`: each main loop iteration (Emscripten's main loop looks it up in the
  engine's table at every iteration: the table's `get` answers it with the promising function; the next iterations
  are skipped while one is suspended) and each console command of the page's (`exec`: the command's text in the
  engine's heap, `Cmd_ExecuteString` called promising — `map` spawns the map's server in the command itself, its
  `.bsp` read whole: outside a frame that read held the page 4-8 s at 1 MB/s), after the frame under way; the page's
  other calls into the engine and its timers (`emscripten_set_timeout`) wait for the frame's end;
- the engine's **reads** (`fd_read`, `fd_pread`) are WebAssembly built by the page: a read asks first (the file's
  node, `orthrosStreamed.soon`: in the page, or there within 10 ms of the page's thread — the browser's copy), and only
  a read that must wait calls the suspending import (a `WebAssembly.Suspending` import called outside `promising`
  throws, whatever it returns: the engine's `main()` reads as before, on the page's thread); a frame that has held the
  page's thread 100 ms since its last turn gives it one at its next read (a message to itself), as OpenMW's loads do;
- the engine's **setjmp / C++ exception trampolines** (`invoke_v`, `invoke_vd`, `invoke_vi`, `invoke_vii`) are
  WebAssembly built by the page: Emscripten's are JavaScript, `COM_Frame` runs inside a `setjmp` (every frame's calls
  go through one) and JSPI cannot suspend through a JavaScript frame. The same semantics: the call through the
  engine's table in a `try`; a JavaScript number caught (`WebAssembly.JSTag`: Emscripten's longjmp throws `Infinity`, a
  C++ exception its pointer) — the stack pointer restored, `setThrew(1, 0)` —, anything else thrown on.
A browser without JSPI or `WebAssembly.JSTag`, or an engine whose imports or exports differ, runs as before (logged:
"Engine reads wait on the page"); `?jspi=0` turns it off. `portSession.suspend`: the counts (frames' suspensions and
their time, the page's turns, the iterations skipped, the calls put off, the longest the engine held the page's thread
at once and its reads then).

Measured (`maps.mjs --steps "wait 3,map c1a0,wait 5,changelevel c1a0d" --net 1024 --latency 40`: Chrome's emulation,
1 MB/s; a scratch server with an empty learned order — every read of the maps from the network —, a new browser each
run, SwiftShader, 4 cores; `freeze`: the page's long tasks during the load):

| Half-Life | `map c1a0` | its longest freeze | page held | `changelevel c1a0d` | its longest freeze | page held |
|---|---|---|---|---|---|---|
| before (`?jspi=0`, 2 runs) | 33.0, 30.7 s | 12.8, 15.1 s | 27.1, 29.7 s | 4.6, 4.8 s | 3.3, 3.3 s | 4.4, 4.5 s |
| after | 31.5 s | 0.12 s | 0.5 s | 4.7 s | 0.08 s | 0.14 s |

The same waits (453 and 59), 400 and 41 of them suspensions (the others answered within the 10 ms spin); the load
times within the runs' spread; the session's longest stretch of the engine on the page's thread 124 ms (one read in
it), 2 turns given. The page's commands run outside a frame first (one run each): c1a0 39.1 s, its longest freeze
4.1 s; with the turns, 46.6 s and 7.6 s — the `map` command's synchronous `.bsp` read (2 synchronous fetches) holding
the link and the page. The start (`--steps "wait 1"`, to the page's `running`, sides alternated): 42.0 s without,
42.1 s with. A command that loads a map now returns before the map is in: the tools that wait for it (`check.mjs`,
`perf.mjs`, `tools/bench/data-matrix-run.mjs`) wait for the game shown and its frames no longer suspended for 2 s
(`portInGame`, tools/bench/port-perf.mjs). `check.mjs half-life-original-en solo --guest` and
`counter-strike-hl-arsenal-en solo --guest --no-save` pass (a scratch server, unthrottled); the multiplayer check not
run (it plays on the live dedicated servers).

Not covered: the engine's start (its `main()`, before its main loop: the learned startup set is loaded before it); a
frame suspended in the middle of its drawing shows what it drew so far (a frame's reads come before its drawing, a load
draws its loading plaque first); the sound callback goes on while a frame waits (SDL's copy of the engine's last
mixed buffer: silence in a load, which clears it; a short repeat at a sound read mid-game, where the page used to
stall the output).

## Game modules built from source

The browser release's game modules were recovered from a deployed build whose sources no longer exist.
`tools/goldsrc/build-modules.sh` builds Counter-Strike's from public sources instead, pinned in `lock.json` "modules":
`Velaron/cs16-client` at `15278ca` (the commit the recovered build started from) with its submodules — the client,
`mainui_cpp` (the menu), `ReGameDLL_CS` (the game server). Each of `modules.builds` is a release of its own, its patches
on these sources: `xash3d-web-1.2.2-cs16-15278ca-r2` (Counter-Strike as its sources give it) and
`xash3d-web-1.2.2-cs16-15278ca-arsenal-r12` (the Half-Life Arsenal, below). A release holds the engine files of
`xash3d-web-1.2.2` (checked against the lock) and under `counterstrike/cstrike/` the three WebAssembly modules,
`dlls/cs.so` (the same server compiled natively for the 32-bit dedicated server: `multiplayer.gameLibrary`) and
`orthros-bots.pk3`; a build's `assets` add archives of their own (Half Strike: `orthros-pokemon.pk3`, below). A build
that says `"gameFiles": true` (`…-r3`, `…-arsenal-r13` and later) has every archive's members as loose files too, under
`gamefiles/cstrike/` (below): what the manifests use since; the archives stay for the releases' older manifests. The
older builds rebuild as pinned, without `gamefiles/` (a manifest on `…-r2` would otherwise get both).

### The release's own game files (2026-10-27)

The files Orthros builds for a game — the bots' profiles and navigation meshes, Half Strike's models, sprites and
sounds — are game data like the game's own, not engine files: a GoldSrc release's `gamefiles/` is laid over the
version's files exactly as an re3 release's ("The engine's files over the version's", below; `releaseGameFiles` in
`src/server/game-files.js`, the catalog's `overlays` for both runtimes). The rules:

- **Where.** `gamefiles/<game folder>/<path>` in the release: `gamefiles/cstrike/maps/de_dust2.nav` is the game's
  `cstrike/maps/de_dust2.nav`. `tools/goldsrc/release-gamefiles.py` writes an archive's members there (the archive's
  folder is the game folder), each listed in `release.json` (`files`, `gameFilesFrom`); `build-modules.sh` runs it
  on every archive of a build that says `"gameFiles": true`. **A loose file's time is its bytes'** (drawn from its
  sha256), not its archive's, which every build writes anew: the browsers' blocks are keyed by path, size and time,
  so a rebuild makes a returning player fetch the files whose bytes changed only (one mesh, not every mesh and model),
  and a changed file never keeps an old key, even at the same size. `--derive <engines> <from> <new> <archive>...` makes a
  new release from an installed one without rebuilding it (its files copied with their times, `derivedFrom`): how
  `…-r3` and `…-arsenal-r13` came from `…-r2` and `…-arsenal-r12`, keeping their meshes (a rebuild learns them again,
  one differing). Run `tools/ops/engine-br.mjs` on the new release then (its `release.json`). Two archives giving one path,
  a member outside its folder, a path the release has already: refused.
- **Spelling.** The top layer names a folder: its folders take the game's spelling (`cstrike`, `maps`, `models`,
  `sound`, `sprites`), or every path under them changes for the browsers — their learned order and block store keyed
  by those paths.
- **What follows.** The version's tree (`/api/tree`), `/game/`, `/gamez/` (precompressed units), the learned order
  (`/api/prefetch`: a file read before the menu joins the launch set, the rest is fetched in the background or when a
  map's load reads it), the OPFS store, Prepare's and the whole download's sets, the light copies (a WAD there gets
  one as any). The home card's engine figure loses the archives (`launch.engine`); a file the menu does not read is not
  in the launch set either.
- **Not in `goldsrc.extras`.** A manifest moving to such a release drops those archives from its `extras` (both:
  the engine would find each file twice). Its page is unchanged; a page open on the older release keeps its archives
  (`/engines/_c/`).
- **The dedicated server** links the same tree (`linkGameLayers`: the overlay first; `server.mjs` reads the catalog
  over its `--engines-dir`): the loose meshes, no archive. `bot-nav.mjs` links the game's own layers only (the overlay
  would give the server a mesh to load instead of learning one).
- **A map's load.** A map's navigation mesh, `maps/<map>.nav`, is announced with its node graph when the page runs the
  map's server ("Map loads announced": one round trip with the map's other files, not a wait of its own). What the
  game's server precaches at every map's load without the map naming it is declared by the release: an asset of the
  lock that says `"mapPrecache": true` (`--map-precache=<archive>` to `release-gamefiles.py`) has its members listed in
  `release.json` `mapPrecache` (relative to the game folder); `/api/manifest` gives the list (`mapPrecache`) and the
  page announces it after each map's own files, whoever runs the server (its clients load what it precaches): Half
  Strike's 72 Pokémon files are fetched in parallel at a first session's first map, not one demand read each.

Measured (2026-10-28, tools/bench/data-matrix.mjs, new device, 2 runs each, before = main with `…-r2` / `…-arsenal-r12`;
the table in docs/slow-network.md "A port's own archives as game data"): to the menu Half Strike 298 → 160 s and CS
rebuilt 175 → 126 s at 85 KB/s, 37.5 → 25.8 s and 34.9 → 27.4 s at 1.8 MB/s; to the first map 751 → 667 s and
580 → 524 s, 65.0 → 61.2 s and 55.1 → 50.8 s; engine bytes before the menu 15.05 → 3.63 MB and 8.47 → 3.53 MB. Half
Strike's first map load grows by the Pokémon files it now fetches (+70 s of demand wait at 85 KB/s), less than the
menu saves. Solo checks of the three versions and the Half Strike multiplayer check pass on r3 / r13.

- **Sources.** `data/engines/src/cs16-client` stays at the pinned commits (checked, clean); a build works on a copy in
  scratch, where its patches (`tools/goldsrc/patches/`) are applied. The common ones: a few one-line portability fixes
  (Emscripten is neither Linux nor Apple for these sources), the client's engine version check accepting the build
  number `-1` the WebAssembly engine reports, options to skip the YaPB bots and the downloaded bot graphs,
  `SOURCE_DATE_EPOCH` for ReGameDLL's build date, and `-bots`: bots on a dedicated server too (ReGameDLL decides it at
  load, before `bot_enable` can be set).
- **WebAssembly.** In the pinned image `emscripten/emsdk:4.0.23` (the engine's Emscripten), without network.
  `cmake/emscripten-side-modules.cmake` makes each shared library a side module (`-sSIDE_MODULE=1`), as the engine's
  own build does; `cmake/hidden-visibility.cmake` compiles the server with hidden visibility, as the recovered one was:
  Emscripten's dynamic linker has one symbol table for every module, where the client's same-named weapon and entity
  symbols would otherwise bind in place of the server's. The menu renders fonts with stb_truetype (no FreeType).
- **Bots.** Counter-Strike 1.6 ships no bot data: `orthros-bots.pk3` (and `gamefiles/cstrike/`) holds the profiles of
  cs16-client's extras (`BotProfile.db`; not `BotChatter.db`, whose loading crashes the dedicated server) and a
  navigation mesh per official map, `maps/<map>.nav`, learned by the build's native server (`tools/goldsrc/bot-nav.mjs`: one bot on a map without a
  mesh learns it, 15 to 90 s a map, four at once) on the files of `modules.bots.game`. The bots read it through the
  engine's file system, archives included. (A map without a mesh would be learned by the game itself, into its
  writable `maps/` folder: not checked.)
- **Reproducible.** The pinned commit's time is the build time the sources record: two builds give the same
  WebAssembly modules, and the script refuses one whose SHA-256 differs from the lock's. The meshes nearly so (between
  two builds one of the 25 differed, `de_torn`, by 0.03 %): the bots' archive (sorted entries, a fixed date) is not
  pinned, nor the native library, which depends on the host's g++; their digests are in the release's `release.json`.
- **Checked** (2026-10-14, headless Chromium, `check.mjs` and a probe): the rebuilt modules behave as the recovered ones —
  same exports for the server (216), every entry point of the client and menu; two players on the dedicated server,
  first with Valve's `cs.so`, then with the native ReGameDLL, move, see each other and get the same score. Single player
  on a listen server (`solo.commands`): team menu, rounds, bots that play.

## Half Strike (the Half-Life Arsenal mod)

`counter-strike-hl-arsenal` ("Half Strike" since 2026-10-15; its ids unchanged): Counter-Strike 1.6 with the fourteen Half-Life weapons bought beside its own — the two
Half-Life tabs of its buy menu (below), or the console aliases of the table. Both teams, every map, anywhere and at any
time of a round (`mp_buy_anywhere 1`, `mp_buytime -1`: the mod's defaults), Counter-Strike's economy (`$800` to start,
its rewards; `mp_startmoney` among the manifest's commands changes it). Their ammo is bought as any gun's (`,`/`.`):
the 9mm handgun and the MP5 share Counter-Strike's 9mm, the shotgun its buckshot.

| Weapon (alias) | Menu, slot | Price | Damage | Notes |
| --- | --- | --- | --- | --- |
| Crowbar (`crowbar`) | 1, knife | $200 | 25 a hit, 0.35 s | beside the knife |
| 9mm Handgun (`9mmhandgun`) | 1, pistol | $300 | 22, 17 rounds | secondary: quicker, wilder |
| .357 Magnum (`python`) | 1, pistol | $700 | 65, 6 rounds | zoom |
| MP5 (`9mmar`) | 2, primary | $1450 | 21, 50 rounds, 10 a second | M203 contact grenade (`argrenade`): 100 blast, $250, 2 at most |
| Shotgun (`shotgun`) | 2, primary | $1600 | 6 pellets of 18 | secondary: both barrels |
| Crossbow (`crossbow`) | 2, primary | $2400 | bolt 50, then a 40 blast | zoom: an instant 100 |
| Hornet Gun (`hgun`) | 3, primary | $2000 | 15 a hornet | 8 that grow back; homing, or straight darts |
| Gauss (`gauss`) | 3, primary | $3200 | 20 | charged up to 200: through walls, pushes its shooter |
| RPG (`rpg`) | 3, primary | $3600 | 120 blast | follows its laser spot; 3 spare rockets at most |
| Egon (`egon`) | 3, primary | $4400 | 12 every 0.1 s | a continuous beam |
| Hand Grenade (`handgrenade`) | 4, grenade | $250 | 100 blast | cooks from the pin, 3 s; 1 at most |
| Satchel Charge (`satchel`) | 4, grenade | $450 | 150 blast | click: thrown, then set off by its radio; right click: another thrown; 2 at most; gone with its owner |
| Tripmine (`tripmine`) | 4, grenade | $400 | 150 blast | on a wall; its beam is set off by enemies only, the mine by shots; 2 at most |
| Snarks (`snark`) | 4, grenade | $400 the 3 | 10 a bite, a growing pop | hunt the nearest enemy for 15 s; 6 at most |

Prices since r5 about a fifth below their Counter-Strike counterparts'; a gun comes with its spare ammo, as at each spawn
(`mp_refill_bpammo_weapons 2`, the mod's default). The appearance menu has Half-Life's player models too (keys 5 to 9,
0 at random): on the Terrorists' side Black Mesa's enemies (HECU marine and recon, G-Man, zombie, robo), on the
Counter-Terrorists' its defenders (Barney, Gordon Freeman with and without his helmet, Gina, a scientist); a look follows
its player to the other side at the same rank, and gives way to the VIP's model. Bots and auto-join pick one at random
among all. These models have Half-Life's sequences, not Counter-Strike's (`ref_aim_ak47`, `crouch_shoot_c4`, the
`ACT_DIE*` activities): the server takes the nearest it has — the extension of the weapon's kind (bare hand: `crowbar`,
`onehanded`; pistol: `onehanded`, `python`; long gun: `mp5`, `shotgun`), then the plain action — and for a death,
Half-Life's (`ACT_DIESIMPLE`, `ACT_DIEBACKWARD`…, else `die_simple`), so they fall instead of standing in the first
sequence. No shield with them (no hitbox for it), nor with Half-Life's pistols (no shield animations): the buy menu shows
these greyed, the server refuses them.

Balance is Counter-Strike's scale, not Half-Life's (a player has 100 health and usually kevlar): the guns' damage as
their nearest Counter-Strike counterparts', their armor penetration as these (the crowbar the knife's, the .357 the
Desert Eagle's, the zoomed crossbow the Scout's, the Gauss and Egon the Desert Eagle's), the explosives the HE
grenade's 100 for a grenade, the C4's role for none.

The `hl-arsenal` patches port the Half-Life SDK's weapons (`crowbar.cpp`, `glock.cpp`, `python.cpp`, `mp5.cpp`,
`shotgun.cpp`, `crossbow.cpp`, `hornetgun.cpp` and `hornet.cpp`, `rpg.cpp`, `gauss.cpp`, `egon.cpp`, `handgrenade.cpp`,
`satchel.cpp`, `tripmine.cpp`, `squeakgrenade.cpp`) onto ReGameDLL's weapon classes (`dlls/wpn_shared/wpn_hl.cpp`,
`dlls/hl_weapons.h`) and their client events (`cl_dll/events/event_hl.cpp`, from `ev_hldm.cpp`). The models, sounds,
sprites and event scripts are the Half-Life ones already in the game's `valve` folder; nothing of the game's is copied
or changed.

- **Ids past 32.** Counter-Strike's ids fill the 32 bits of a player's `weapons` field: these are 32 to 45
  (`MAX_WEAPONS` 64 on both sides, the engine predicts 64). The client learns which a player owns from the `HLWeapons`
  message (its own bits), for the weapon menu and the HUD. Their ammo types follow Counter-Strike's (`AmmoType`).
- **Not predicted.** The current weapon id the client predicts from has 5 bits (`delta.lst`): while a Half-Life weapon
  is held, the server sends 0 and the client predicts nothing. Its animations come from the server (sent even to a
  predicting client), its fire effects from its events, which reach the shooter too.
- **HUD and kill icons.** Half-Life's `sprites/weapon_*.txt` name sprite sheets (`640hud1.spr`, …) whose names
  Counter-Strike's own shadow: the client loads them, for these weapons only, from `valve/sprites/` of the game tree
  (its root is a search path of the engine; its file names lowercase). The death notice icons (`d_*`) of the Half-Life
  `hud.txt` join Counter-Strike's: `d_hl_*` where Counter-Strike has one of the same name (`hl_grenade`, the hand and MP5
  grenades, shows `d_hl_grenade`); a bolt's kill is `bolt` as in Half-Life. The MP5's grenades are counted left of its
  clip.
- **Counter-Strike's rules.** One primary, one pistol: buying one drops the other of its slot; the crowbar beside the
  knife, the explosives in the grenade slot (bought again: one more, up to their limit; not dropped). Weights as
  Counter-Strike's, so a bought gun is drawn. Dropped and dead players' guns fall with their Half-Life world model.
  The freeze period stops the attacks that fire, the secondary ones too. Bots neither buy nor pick them up (their logic
  knows Counter-Strike's weapons only).
- **Teams.** Hornets and snarks hunt enemies only (in free for all, anyone but their owner); a tripmine lets its owner's
  team through. Explosions hurt as a grenade's (`DMG_EXPLOSION`: Counter-Strike counts the kill, which a bomb's
  `DMG_BLAST` would not), through no wall but through bodies, and not the attacker's teammates without friendly fire;
  their owner, yes.
- **Rounds.** A round restart removes what the weapons left in the map (grenades, charges, mines, snarks, hornets,
  rockets, bolts).
- **Effects.** The Egon's beams are the server's for every player, its shooter included (the Half-Life client's own
  beams follow a predicted aim this client does not have). Explosions are Half-Life's (Counter-Strike's grenade
  explosion is the flashbang's).

### Poké Balls (r7, official models r8)

Three more items of the grenade slot (`pikachu` $1000, `charizard` $1400, `blastoise` $1300; ids 46 to 48, after the
snarks; one ball carried and one Pokémon out at a time; bots do not buy them). Thrown like the hand grenade, the ball
bounces, wobbles at rest and opens (lid away from the thrower, a flash): the Pokémon comes out beside it
(`monster_pokemon`, `wpn_shared/wpn_pokemon.cpp`). It follows its owner (the bots' navigation mesh, else straight
steering; back beside the owner past 1500 units or stuck), and as soon as the owner fires (the enemy nearest to their
aim) or the owner or the Pokémon is hurt (the attacker) it charges and attacks within 400 units (10 m since r9) with line of
sight, until the target dies, hides 6 s or runs away; then it follows again, after a short victory when its own hit
killed. Teammates are never hurt (friendly fire: only its target); kills are credited to the owner, weapon `pokemon`.

| Pokémon | Health | Speed | Attack |
|---|---|---|---|
| Pikachu | 90 | 300 | Thunderbolt: 22 every 1.1 s, a beam from its cheeks, the target at half speed 0.4 s |
| Charizard | 160 | 240 | Flamethrower: 1 s stream, 7 every 0.15 s in a 25° cone, then 2 s cooldown; burning 2 every 0.5 s for 2 s |
| Blastoise | 220 | 210 | Hydro Pump: 34 every 1.9 s from both cannons, pushed back 380 units/s |

It flinches when hurt, dies (falls, stays 3 s, fades), goes back to its ball (a red flash) when its owner dies,
disconnects or changes side; a round restart removes Pokémon and balls. Health goes to the clients in the `PokeHP`
message (entity, percent, species, team, owner), at each change and after each HUD reset: the client draws a bar
above each visible Pokémon (name · owner; green for one's own with a gold frame, red for enemies', a trail of the lost
health; fading with distance, hidden behind walls) and keeps Pokémon models lit at least as a dim room would (32/64)
— otherwise near black in the maps' shade. The buy menu's ninth tab shows the three, turning, with their figures.
`pk_test <species> [spawn|enemy]`, `pk_test info|clear` (with `sv_cheats 1`) give a ball, spawn one, arm an enemy bot.

**Assets from our own code.** `tools/goldsrc/assets/` (Python 3, numpy and Pillow) writes `orthros-pokemon.pk3`
deterministically at the release build: a GoldSrc studio model writer and reader (MDL 10, checked by `test_mdl.py`),
signed distance field modelling meshed and decimated per rigid part, painted and baked textures quantised to 256
colours, keyframed and procedural animations (gaits matched to the server's speeds), sprites (IDSP 2), synthesised
sounds and HUD icons, and an offline renderer that draws a model's sequences to PNG (`render.py`) — how the models were
judged before the engine. Models: `models/pokemon/{pikachu,charizard,blastoise}.mdl` (sequences idle, walk, run,
attack, flinch, die, spawn, victory), `w_`/`p_`/`v_pokeball.mdl` (the view model: a gloved hand; the ball neutral, the
same classic one for the three); sprites `zap`, `fire`, `water`, `flash` (additive: black only where the palette entry
is exactly 0, the engine's texture gamma lifting the rest), `hud`, `d_pokemon`; 19 sounds.

**Official models (r8, the owner's choice: personal use).** When `$POKEMON_OFFICIAL_DIR` holds them
(`data/installers/pokemon-official/`, outside Git; the release build checks them against `lock.json` "sources"), the
three Pokémon are the games' own models, converted by our code (`gltf.py`: a glTF 2.0 reader; `official.py`: axes,
scale, the rig pruned to what vertices and animations use, four bone weights a vertex, textures quantised to 256
colours each, animations resampled): Xash3D draws smooth skinning (`STUDIO_HAS_BONEWEIGHTS` with
`STUDIO_HAS_BONEINFO`, up to 4 weights, 128 bones). Pikachu (its rig, its Thunderbolt; the rest animated on its
bones, with expression decals), Charizard (Scarlet/Violet's file with the full official animation set, its shiny
textures recoloured to the normal colouring measured on the X/Y model's), Blastoise (its rig, every sequence animated
on its bones). Without the sources the generated models are built instead. Converted files exist only in the
release's archive in `data/engines/`, never in Git.

### Le M (r9)

The owner's brother, at his request, in the buy menu's tenth tab, "Others" (key `0` among the categories): `lem`,
$1500, a companion like the Pokémon (one companion at a time, Pokémon or Le M). It comes as a laptop (weapon 49,
`models/others/v_laptop.mdl`: the gloved hands typing; its screen's code is one of 24 skins the client turns while it
types). Firing types for about 1.2 s, Enter, and Le M is summoned where the owner looks, within 400 units and in their
sight: Matrix code rain (`sprites/others/coderain.spr`), his green lattice hologram (skin 1 of `models/others/lem.mdl`),
then his body, solid after 1.5 s. Health 150, run 250; "Hack": 18 every 1.2 s, a green code beam from his hand, and the
victim's screen scrambled for about 0.6 s (`LemHack` message: green blocks, hex and binary, shifted slices). He
dissolves into pixels when he dies or goes back; kills `lem` (icon `d_lem`). `pk_test lem [spawn|enemy [distance]]`,
`pk_test hurt [n]` (cheats).

His model comes from his photos: identity-preserving full-body references (fal `nano-banana-pro/edit`), a multi-view
reconstruction (`meshy/v7/multi-image-to-3d`, chosen over Tripo and Rodin for the face and glasses) rigged with
animations (`meshy/rigging/multi-animation`), kept in `data/installers/le-m/` (outside Git, pinned in `lock.json`
"sources", `$LEM_DIR`), converted by `pokemon/lem.py` (decimated to 7200 triangles with UV seams and weights kept,
4 bone weights, the clips mapped and trimmed, the attack, flinch and spawn authored on his rig); without them a
stand-in. The fal key lives in `/root/.config/orthros/fal.key`, never in Git.

### Bricks and building (r11)

Fortnite-style building, on or off per room (`mp_build`, the lobby's "Building"; on in solo), with one resource:
bricks (`mp_build_bricks`, the lobby's "Starting bricks": each player's count at every new round, 999 at most).

- **Bricks.** A bullet impact on the map or a brush entity (not a player, a Pokémon nor a built piece) drops a pile of
  5 bricks below it, a little towards the shooter — once per shot and surface (a shotgun blast: once per surface) —,
  an explosion near a wall one pile. Piles merge within 48 units (250 at most), vanish after 60 s, 120 at most (the
  oldest goes); walking over one picks it up (`Bricks` message, the HUD's count, a "+n").
- **Building.** F (the flashlight's key) toggles build mode: the weapon holstered, a blueprint tablet in hand
  (`models/build/v_build.mdl`), the build bar (wall, floor, ramp, roof; 1–4 or the wheel; R turns the piece), and the
  blueprint — the piece's model, additive, blue where it may be built, red where not (the reason beside the bar) — on
  a 128-unit grid at the aim. Fire builds it for 10 bricks; it grows in 0.4 s from a third of its 300 health. The
  grid is `wpn_shared/build_grid.h`, shared by the server (which recomputes the spot from its own view of the player
  and checks reach, the world, players and Pokémon, the slot, caps and bricks) and the client's blueprint; a slot that
  cuts into the map gives way to the one a tile nearer (walls: up to three). Walls and floors are boxes; ramps and
  roofs collide as invisible 16-unit steps (the engine's collisions are axis-aligned boxes), climbed as a ramp.
  60 pieces a player, 400 in all, entity margins kept.
- **Destruction.** Everything that damages hurts pieces (explosions twice): bullets, knife, grenades and the Half-Life
  explosives, Pokémon and Le M; a teammate's only with friendly fire, a builder's own always. Two crack skins, then
  brick debris (`TE_BREAKMODEL`) and a sound; whatever rested on it falls. Every piece and pile goes at a new round.
- `build_give <n>` (cheats), `build_info`, `build_debug 1` (why the blueprint is refused). Models, sprites and sounds:
  `pokemon/bricks.py`.

### Languages (r12)

The mod's own texts — its team, look and buy panels, the build bar, the Pokémon's and Le M's, its refusals and centre
messages — come in English and French. The client's cvar `ars_lang` (`en` by default, `fr`; archived and in the user
info, so the server answers each player in theirs) picks them, the change seen at the next frame; the manifest's
`goldsrc.languages.<code>.commands` set it for the language chosen on the home page. Counter-Strike's own messages
(the game's resource files) stay as the game has them.

### Its own menus

The mod's client draws its team, appearance and buy menus itself (`cl_dll/arsenal_ui.cpp`), in the page's look: the
original game's are VGUI panels of a library not available in WebAssembly, the text menus their fallback.

- **Team**: the two sides, a player model of each turning in its card (their looks in turn), how many play in each;
  auto-select, spectate, cancel when allowed. **Appearance**: the side's looks, each turning with its name.
- **Buy**: eight tabs (pistols, shotguns, SMGs, rifles, machine gun, equipment, the Half-Life guns, the Half-Life heavy
  weapons and explosives), the items the player's team may buy with their price (red when too dear, "owned"), and the
  hovered one turning in 3D (drag to turn it) with its figures: damage (pellets), fire rate, armor piercing, range
  (damage kept at 1000 units), mobility (speed), magazine, a line on its use. Its price is the server's (Kevlar + Helmet:
the helmet alone, $350, over a full vest), what it would refuse greyed (a full vest again, a shield with a Half-Life
pistol or look, a Half-Life pistol with a shield). A model lies along its longest axis on the screen (a principal axes fit of its
vertices where its first frame's bones put them: the files' own orientations are arbitrary, their animation lays them),
heavier end down, and fills the frame by its vertices — measured again, before being drawn, swaying in the
perspective of a frame away from the screen's middle, where its nearer end grows; the player models stand in their idle
sequence, their blends and controllers neutral. Click buys (the server's buy aliases);
  keys: a tab's number then an item's, `0` back, the wheel or arrows change tab, `,`/`.` ammo, `B` or Esc closes.
- **Other text menus** (radio, the server's): a panel of the same look. The radio menus were not shown at all: the
  client replaced them with touch-screen configurations.
- **How.** The client announces its menus with the user info `_ars_ui 1`: the server then sends its VGUI menus
  (`VGUIMenu`, as to a client with VGUI) instead of text ones, and the client draws them. The page's `_vgui_menus 0`
  still holds for the other games. The models are entities of the frame, placed close in front of the view at the
  panel's place (their transform and light set in `StudioModelRenderer`), over backdrops drawn in the world just behind
  them; the HUD (but the chat and the kills) and the weapon in hand hide while a panel is open.
- **The mouse.** This engine sends the client no mouse moves (`IN_ClientLookEvent` is never called): while a panel is
  open the client turns the engine's touch "client only" mode on, in which the engine shows the mouse's cursor (the
  page frees it, as in a menu) and a client button over the screen gives its presses (`+ars_click`), the engine
  its position (`GetMousePosition`).
- **Cost** (headless Chromium, SwiftShader, 1280×756, the same view): 44 frames a second in the game, 22 with the team
  or appearance menu, 20 with the buy menu, 38 with the radio menu. In the buy menu, per frame: about 12 ms for its
  shapes (one draw call: pixels blended, SwiftShader's CPU rasterizer), 14 ms for its texts (the engine draws each of
  its ~550 characters by itself), 5 ms for the model and its backdrop. Not measured on a GPU.

## Browser storage

IndexedDB database `orthros-port:<game>:<version folder>` (the installation; unchanged since the first release):
`content` holds the game files fetched, whole (`<path>\n<size>\n<mtime>`) or as 64 KiB pieces (the same key and
`\n#<piece>`); entries of other files or older versions are deleted at the start. The player's profile is the game's,
shared by its versions (docs/profiles.md): IndexedDB `orthros-profile:<profile key>`, whose `profile` store holds the
engine's writable tree (saves, configuration), written as soon as the engine has closed a file it wrote (or removed or
renamed one: `src/ports/profile-keeper.js`, the next task, one write a second at most), every 10 s otherwise (a file
kept open, a log), when the page is hidden and on quit — before
2026-11-09 the installation's own `profile` store, merged into it once at the next start (`src/ports/port-profile.js`)
and left there as an old copy; OpenMW's `/userdata` the same way (`orthros-profile:<key>[:user:<scope>]`), its
multiplayer, session and launcher state still the installation's. A signed-in player's profile is also on the account
under the profile key (`src/web/cloud-sync.js`: the game's writable tree less logs, screenshots, bots' navigation
meshes and the decals' cache): restored before the engine starts when the account's is newer, sent every minute when it
changed and when leaving; a profile replaced so is kept aside in `profile` under `aside-<date>`.

## Multiplayer servers

One server manager per version, `orthros-goldsrc@<manifest>` (systemd, `DynamicUser`, its state in
`/var/lib/private/orthros-goldsrc/<manifest>`), runs `tools/goldsrc/server.mjs`: it links the version's files into
`$STATE_DIRECTORY/game` (the engine reads one directory) and runs native dedicated servers on 127.0.0.1 only — its
permanent one (room 0: `multiplayer.port`, `multiplayer.map`, the game's map rotation, started again if it stops) and,
with `multiplayer.rooms`, those players create.

- **Rooms.** A room is a dedicated server of its own on a port of `rooms.ports`, with the name players gave it (its
  `hostname`), the map they chose (from `multiplayer.maps`, else every map of the game folder; it stays on it), its size
  and bots (`rooms.bots`: its commands with `{n}`, its command-line `args` — ReGameDLL's `-bots`). It writes to
  `rooms/<index>/`. A room without a human player for 5 minutes stops (the engine's `info` counts its human clients;
  the bots are the room's own number). The manager answers on 127.0.0.1:`multiplayer.port` over TCP (the same number
  as its UDP port): GET and POST `/rooms`, DELETE `/rooms/<index>` with the room's key (compared in constant time), for
  the Orthros server only. The unit allows 1.6 GB, 3 cores and 192 tasks
  (a server takes about 150 MB).
- **The lobby** (`src/ports/goldsrc/lobby.js`): in the page's loading screen and over the game (the header's "Online
  games"), the version's games with their map and players, joined in a click — the engine started first if it is not —
  and the form that creates one: a name, a map picked on its picture, a size and bots (− and + buttons), the version's
  options as buttons side by side (`rooms.options`: Counter-Strike's bots' team, `bot_join_team`, and starting money,
  `mp_startmoney`); beside them, the chosen map large with the game's name over it and a summary of the game (its size,
  bots, options and places), which follows the form as it scrolls; its buttons stay at the bottom of the box. Escape
  closes the form (over the game, a first Escape the form, a second the overlay); an error on a field (the name) marks
  and focuses it. The maps come by group when the version names
  `multiplayer.mapGroups` (Counter-Strike's classic modes: bomb defusal `de_`, hostage rescue `cs_`, VIP assassination
  `as_`): each group a title above its cards, a filter above the maps and a badge on its cards (`short`, `icon`), its
  `description` under the chosen map's picture; a map goes to the first group naming it (`maps`), else to the first
  with one of its `prefix`es, the others last ("Other maps"). Nothing in the page names a group: they come with
  `GET /api/rooms` (`mapGroups`). A map's picture is the game's own overview (`multiplayer.mapImage`, `/api/map-image/<manifest>/<map>`,
  compressed once by the server), drawn smaller by the page with its keyed pure green turned into the panel's dark, and
  loaded when its card comes into view; a map without one gets its name on a pattern. Each room is also in the game's own LAN list, under its
  name: the relay sends the LAN search to every room, room i answers as 10.87.0.<i+1>:27015 (127.0.0.1:8080 too for
  room 0). The home's cards tell how many games are online and how many play.
- **Ports.** Half-Life: UDP 28015, rooms 28100-28103; Counter-Strike (rebuilt): 28017, rooms 28120-28123; Half
  Strike: 28018, rooms 28130-28133 (28016 and 28110-28113 were the recovered Counter-Strike's, removed on 2026-10-18).
  The catalog refuses a port two versions take.

```sh
python3 tools/goldsrc/install-engine.py          # browser engine release -> data/engines/
sh tools/goldsrc/build-server.sh                 # dedicated server -> data/engines/ (gcc, 32-bit libraries)
sh tools/goldsrc/build-modules.sh                # Counter-Strike modules from source -> data/engines/ (Docker, g++ -m32, the game's files)
install -m 644 tools/goldsrc/orthros-goldsrc@.service /etc/systemd/system/ && systemctl daemon-reload
systemctl enable --now orthros-goldsrc@half-life-original-en orthros-goldsrc@counter-strike-rebuilt-en orthros-goldsrc@counter-strike-hl-arsenal-en
tools/with-browser-slot.sh node tools/goldsrc/check.mjs half-life-original-en solo --url https://orthros.chalco.website --reload
tools/with-browser-slot.sh node tools/goldsrc/check.mjs counter-strike-hl-arsenal-en multiplayer --url https://orthros.chalco.website --join-keys "{n},1"
```

Each page has 180 s to start its game (engine, account saves, files); `--boot-timeout <s>` gives it more (a cold
cache, a slow link).
The multiplayer check (2026-10-23) reads the players from the engine's `status` lines (`tools/goldsrc/status-lines.mjs`:
a `name (1)` is still that player), clicks the game as a mouse does at its middle once nothing covers it (Playwright's
element click never "lands" once the game captures the mouse at its pointerdown: the next events get the capture's
coordinates — the header), frees the other player's mouse from its page before switching pages (else the browser
frees it, escape.js sends that page's game an Escape and its menu opens; `escapes` in the evidence: 0), and closes its
pages at the end (each leaves the server). On a failure: `client-<i>-end.json` / `.png`, each page's last lines.
Checked twice in a row on `counter-strike-hl-arsenal-en` and `counter-strike-rebuilt-en`.

Counter-Strike counts a `kill` only from a player in a team (ReGameDLL's `CBasePlayer::Kill`: no observer, joining
state `JOINED`), so its versions need `--join-keys "{n},1"` and keys that land. Each page presses them once it is in
the game — its engine's `client connected at` line (developer messages, `?debug`): a page connects at once but may
enter half a minute later on a loaded machine, and keys pressed before the server's team menu opens are lost (the
live check of 2026-10-23 failed so, "score after its death: 0", both players still at the team menu). The movement
step then requires a walk (16 units; a player outside any team drifts about one), so a team never joined fails there,
with its reason. Checked 3 times in a row against the live site on each of `counter-strike-hl-arsenal-en` and
`counter-strike-rebuilt-en` (2026-10-23); without `--join-keys`, the check stops at the movement step.

## Same origin

The ports share the Win32 runtime's origin (the owner's choice): their engine code can read this origin's browser
storage and call the account's online-save API with the visitor's session. Account changes still require the password.
The engine files are pinned by SHA-256 in `lock.json` and served only from releases a manifest names.

## Languages (2026-10-18)

A version offers French when its manifest says so: `"languages": ["en", "fr"]` and, in `goldsrc.languages.fr`, the
engine's arguments (`-language french`: the menu's strings in `resource/*_french.txt`) and the folders laid over the
game's (`overlays`: `{ "valve_french": "valve", "cstrike_french": "cstrike" }`). The page mounts each file of such a
folder where the file it translates is (`languageFiles`, src/vfs/game-tree.js), and hides the language folders
otherwise; the player's choice comes from the home card (`?gameLang=`).

The French files are Valve's own, from the Steam depots of 2004-2009 kept on archive.org (Half-Life 72, Counter-Strike
12, Blue Shift 131 for the newer shared menu strings; provenance and hashes in `data/installers/goldsrc-fr/provenance/`):
Half-Life's subtitles and HUD texts (`titles.txt`), menus, chapter titles, loading pictures and its French voices
(1,136 clips; 18 sentence clips exist in no French release), Counter-Strike's HUD, menus and messages, its text
menus, map briefings (all 25) and radio voices. `cstrike_french.txt` and six briefings are Valve's 2015 SteamPipe files
(archive.org item `cs-1.6-language`: only the files dated by Valve's build, every other one byte-identical to the depots'):
1,370 of 1,373 keys — the scoreboard's Money, HP and D. Kit came in English after 2015, never translated. Orthros adds
what the engine's own menu needs: its strings (`tools/goldsrc/l10n/mainui-fr.py` → `mainui_french.txt`), its banner
titles in the style of the English ones (`tools/goldsrc/l10n/banners.py` → `gfx/shell/head_*.tga`) and, in the
French folders, the engine's conversion of the game's `liblist.gam` (`fs_make_gameinfo`) with
`render_picbutton_text 1` — the main menu's buttons drawn as the official French words instead of the English
pictures. `python3 -I tools/goldsrc/install-l10n.py data/installers/goldsrc-fr --apply` puts it all into
`data/games/<game>/base/` (never replacing a different file). Counter-Strike's old text menus have no accents in
Valve's French either (« Choisir une equipe »).

## The recovered Counter-Strike removed (2026-10-18)

The owner removed the game `counter-strike` (its recovered browser modules, kept to compare). Its original files
(`cstrike/`, `valve/` from the HLDS release) are now the base of `counter-strike-rebuilt`, which Half Strike requires;
its manifest went to `backups/manual/removed-2026-10-18/` with the free OpenMW example's.

## State (2026-10-14)

Checked in headless Chromium (SwiftShader) with `tools/goldsrc/check.mjs`, from the home card: Half-Life single
player (moves, saves, loads, quits and finds its save again); Half-Life and the three Counter-Strike games in
multiplayer (two players on the dedicated server see each other, move, and both receive the score when one dies);
`counter-strike-rebuilt` and `counter-strike-hl-arsenal` in single player (`--no-save`: the team menu, moving, eight
players with the bots). With a probe, in the Arsenal: each of the five weapons bought (menu and aliases, money
taken), drawn with its Half-Life model and HUD icon, fired (bullets, bolts — in flight and zoomed, stuck in the wall —
rockets following the spot, the Gauss's beams and charged blast, the Egon's beam), its ammo bought, dropped; the
Gauss and RPG on the multiplayer server too. Blast damage checked on the shooter; hits on other players go through
the same calls as Counter-Strike's weapons, not checked by aiming at one. Not checked: a whole campaign, long
sessions, voice chat, `counter-strike`'s single player (its manifest offers none: it keeps the recovered modules, to
compare). Known upstream messages: Half-Life's optional `ReqState` voice message has no handler; Counter-Strike warns
about its HUD sprite count.

## re3 ports

A version whose `runtime` is `re3` runs the game's original files on a decompiled engine of the re3 family compiled to
WebAssembly (owner's decision D099, 2026-10-19): reVC for Grand Theft Auto: Vice City, the first — a game of its own
on the home (`vice-city-revc`, "Grand Theft Auto: Vice City — reVC"), over the files of the Windows game's card
(`vice-city`), without a copy of them. A second card, `vice-city-orthros` ("Grand Theft Auto: Vice City — Orthros
Edition"), runs the same engine built with Orthros' additions (its windows on keys — the help, the garage… —, a free mode: below, "Orthros' modified
Vice City"), the first left as reVC is. Single player only for now; nothing in it prevents a multiplayer later. The engine release is built by
`tools/re3/build.sh` into `data/engines/<release>/`, outside Git like the GoldSrc engines. Nothing in the server or the
page names a game: release, arguments, environment and settings come from the manifest, the module's name from the
release.

### Manifest

```json
{
  "schemaVersion": 1, "id": "vice-city-revc", "name": "Grand Theft Auto: Vice City — reVC", "defaultVersion": "vice-city-revc",
  "defaults": { "runtime": "re3", "coverFile": "cover.jpg" },
  "versions": [{
    "id": "vice-city-revc", "dir": "1.1-revc", "version": "1.1 · reVC", "languages": ["en", "fr"], "profileSeed": true,
    "requires": [{ "game": "vice-city", "version": "vice-city-1.1-elamigos-2014" }],
    "re3": {
      "engine": "revc-web-e312f97-r1",
      "defaults": { "reVC.ini": { "Display": { "Subtitles": "1" } } },
      "languages": {
        "en": { "env": { "LANG": "en_US.UTF-8" }, "ini": { "reVC.ini": { "General": { "Language": "0" } } } },
        "fr": { "env": { "LANG": "fr_FR.UTF-8" }, "ini": { "reVC.ini": { "General": { "Language": "1" } } } }
      }
    }
  }]
}
```

(Vice City's `data/games/vice-city-revc/`: an empty `base/` and `versions/1.1-revc/`, its cover; the game's files are
the Windows card's, by `requires`. reVC takes its language from its ini file, else from the locale; `0` is American
English, `1` French.)

`src/server/ports/re3.js` (`re3Problem`) checks it; the contract is in `game-manifest.schema.json`. No `exe`. `requires` (no
`mount`): versions of other games, of any runtime, whose files lie beneath this version's own, in order (`underlays`,
as a GoldSrc mod's over its game) — the engine's own files over all; a Windows dependency's own requires are not
followed (they are drives of its emulated machine). The saved profile's key is the installation's,
`orthros-port:<game>:<version folder>`, as the other ports'.

- `engine` (required): the release, `/^[a-z0-9][a-z0-9._-]*$/`.
- `module`: the engine's ES module, a relative path of the release (`/`-separated printable ASCII, 128 characters at
  most, no empty part, none starting with `.`, no `\`). By default the release's only `engine/<name>.mjs` with its
  `engine/<name>.wasm` beside it (a worker's module has none): the code never names the engine's files.
- `args`: the game's command line (`callMain`), each `/^[-+]?[A-Za-z0-9_.=]{1,64}$/`, 32 at most.
- `languages.<code>`, for the language the player chose on the home card among the version's `languages` (16
  languages at most): `env`, the engine's environment variables (set in `Module.ENV` by a `preRun` hook, before the
  runtime starts: its C library copies the environment once, as its constructors run; 32 at most, names
  `/^[A-Z_][A-Z0-9_]{0,31}$/`, printable ASCII values of 64 characters at most); `ini`, settings put in the profile's
  ini files before the start (`{ <file>: { <section>: { <key>: <value> } } }`, printable ASCII: 8 files, 16 sections a
  file and 1 to 32 keys a section at most). A file is a path relative to the game root, with `module`'s rules; a
  section 1 to 64 characters, no `[` or `]`; a key 1 to 64 characters, no `=`, `[` or `]`, not starting with `;` or
  `#`; a value 128 characters at most. Sections, keys and values have no space at either end (an ini reader trims
  them). The schema's patterns say the same; `tests/re3.test.js` checks they agree.
- `defaults`: settings a profile gets once (`{ <file>: { <section>: { <key>: <value> } } }`, `ini`'s rules; a section
  without `=`, not starting with `;` or `#`), the player's own choice afterwards (below, "The profile").
- `unchosen`: for keys of `defaults`, the values a profile may hold that are no player's choice — the engine's own
  default, the old end of a range that grew — (`{ <file>: { <section>: { <key>: [<value>, …] } } }`, 1 to 8 values
  each, `defaults`' rules; names found whatever their case): a default replaces only those (below, "The profile").
- `modes`: the ways to play the version, when the engine has them as command-line options (1 to 4,
  `/^[a-z][a-z0-9-]{0,15}$/`, in the page's order), each `args` (8 at most, `args`' rules) put after `args`. With more
  than one, the loading screen asks (a button each, its note under them, the last one chosen first; `?mode=<mode>`
  chooses at once), and the home card names them (`story`: Story, `free`: Free mode). Without, a single game (`solo`).
  (Orthros' modified Vice City has its free mode in the game's own menu instead: none.)
- `solo`: reserved.

### Engine release

`data/engines/<release>/`: `release.json` (present once installed), the Emscripten ES module and its WebAssembly
(`engine/revc.mjs`, `engine/revc.wasm`: `MODULARIZE` + `EXPORT_ES6`, `export default function (overrides)` returning a
promise of the Module, which exposes `FS`, `ENV` and `callMain`), and `gamefiles/`, the engine's own extra game files
(its text files, its textures). The page passes `canvas`, `print`, `printErr`, `locateFile` (the module's folder in
the release), `noInitialRun: true`, `onAbort`, `onExit`, `orthrosFrame`, which the engine calls after each frame it
displays, and `orthrosMouse(relative)`, which it calls when the game takes the mouse (relative motion) or frees it (its
menus). The engine uses JSPI (Chrome): `callMain(args)` starts the game and returns a promise that settles when its
`main()` returns — the player quit the game from its menu. Input and rendering are SDL2's (Emscripten port) on the
canvas, WebGL 2; audio OpenAL on WebAudio. The engine reads the game's files relative to its current directory,
whatever their case (it lists folders itself), and writes its own there: its `userfiles/` folder (saves, settings), an
ini file at the root, maybe caches.

### The engine's files over the version's

The release's `gamefiles/` is the top layer of the version's game tree (a GoldSrc release's the same way: "The
release's own game files", above): over `versions/<dir>/` and `base/`, its files
replacing same-named ones whatever their case, as a version's replace the base's. The catalog puts it in the manifest's
`overlays` (`gameLayers`, `src/server/game-files.js`), from the server's engines folder (`--engines-dir`): `/api/tree`,
`/game/`, `/gamez/` and the learned reads (`/api/prefetch`) see one tree. A release not installed adds no layer. The
server lists a tree once, and again when the catalog is read (`/api/manifests`) or when a folder laid over it changed
(its inode, change or modification time: a release installed, removed or rebuilt while the server runs), so
`/api/tree` follows the release as `/game/` does. The OpenMW and Windows games' trees are unchanged.

### Server routes

- `/api/manifests`: `runtime: "re3"`, `modes: ["solo"]`, `launchUrl` `/ports/re3/<manifest>/`; `available` when the
  game's files are there and the release is installed (`release.json`, the module and its WebAssembly, `re3Installed`).
- `/api/manifest/<manifest>`: `re3.module`, the module the page imports (the manifest's, else the release's; `null`
  when there is none or several).
- `/ports/re3/<manifest>/`: the page. `/engines/<release>/...`: the release's files, for a release an re3 version names
  (`gamefiles/` included), cached as immutable.

### The page

`src/ports/re3/play.js` is the GoldSrc page without what is GoldSrc's own (lobby, relay, console commands, HUD scale):
the same frame (`createShell`: header, loading screen with the steps engine, files, game, tips; English or French),
the account's saves pulled before the start (a conflict settled by the player), the same mouse (the engine captures
it in SDL's relative mode — pointer lock at the next click — and says so, `Module.orthrosMouse`: the game draws its
own cursor in its menus over a hidden one, so the canvas' CSS cursor, GoldSrc's sign, would have the page lock the
mouse there and leave the menus' cursor in a corner; a click captures it again only while the game wants it; the
header's indicator; full screen with the keyboard locked), the same canvas
sizing (the stage under the header; a window `resize` event when it changes without the window's), the same sound
handling (contexts resumed at the next gesture, the "sound off" button, a level meter for the session's report), the
same telemetry (`port: "re3"`; `start`, `error`, `crash`, `end` with the frame rate).

- **Start.** The module imported from the release, the Module created; the game's root `/game` made, the version's
  tree mounted there from the game data (`src/ports/port-files.js`, as GoldSrc: the learned startup set loaded first,
  the rest in the background), with two options: `asyncReads` — a read of bytes not here suspends the
  engine (JSPI) while they come instead of holding the page (the engine's `fd_read` / `fd_pread`, `src/skel/orthros_fs.js`
  in the fork, ask the file's node, `orthrosStreamed`: missing, ensure, complete — a file the engine reads at random
  wanted whole in the background; GoldSrc has it too since 2026-11-18, its prebuilt engine linked by the page:
  `src/vfs/emscripten-suspend.js`); `rewritable` (GoldSrc has not) — a game file the engine writes anew becomes a file of the profile.
- **Frames.** Counted by `Module.orthrosFrame`: the header's frame rate; the loading screen hides after the first ten.
- **Shared first-launch profile** (the manifest's `profileSeed`, as the Windows games'; `?profileseed=0` turns it off):
  an empty profile gets, before the engine starts, the small files first sessions of the version wrote identical
  (`/api/profile-seed/<manifest>?lang=`, the server's quorum); else the session reports its own, taken at the player's
  first input and sent once it has gone on playing (`SeedWatch`). The ini files the languages and the defaults name stay
  out of it: the player's settings, the screen's size among them.
- **Saves.** In this browser as soon as the engine has closed a file it wrote, or removed or renamed one
  (`src/ports/profile-keeper.js`, shared with the GoldSrc page: the engine's file system watched; the next task, the
  engine's frame over, one save a second at most; a log's writes wait), and every 10 s when the engine wrote since (its
  file system's writes, renames and deletions mark the profile changed: an unchanged profile is neither walked again
  nor written); every minute on the account when changed, when the page is hidden, when leaving by "Games". Until
  2026-11-29 only the 10 s save and the one the page starts as it is hidden kept them: a game saved in the seconds
  before a reload was lost — the browser aborts an IndexedDB transaction still running when the page goes (the owner's
  free game: saved, the page reloaded within those seconds, neither the free mode's "Load Game" nor its "Continue"
  had it; the server's access log showed no copy sent, and the next start found the profile as the previous one began).
  Checked by `tools/re3/mmo-check.mjs --scenario freesaves` (below, "The free mode"). At the game's end, an error or "Games", a save in flight is waited for and a new snapshot taken
  (the engine may have written since that save's).
- **The game ends** (`callMain`'s promise settles, or `onExit`): the profile saved here and on the account, then the
  loading screen says "The game has ended", with "Restart the game" (the page reloaded once that save is done: an
  engine that ended cannot start again in it) and "Back to the games".
- **Errors.** An abort or a failed start: the loading screen with the error and "Restart the game"; an engine that ran
  has its profile saved first (the restart waits for it).
- **The account's save chosen from the header** while the game runs (a conflict the player settles there): the
  engine's files are not replaced under it. The running game's are kept aside in IndexedDB, its saves stop, the
  account's files take the profile's place and the page reloads to start on them. The game over, they wait for its
  restart.
- **Shared world** (a version with `mmo`, docs/mmo.md): `Module.orthrosNet` is the shared link
  (`src/web/mmo-link.js`, the same for any runtime: WebSocket `/api/mmo/<version>/ws`, whole messages queued for
  the engine's `drain`, reconnection with backoff and the LINK_RESET pseudo-record, PING every 15 s, AWAY when the tab
  is hidden, closed when the page goes) with what only the page knows: `user()`, `signIn()` (the account window, a
  modal over the game — full screen too —, closed once signed in; a sign-in, sign-out or another account closes the
  link, and the engine opens it again as the account now signed in), `testing` (`?mmotest`), `testCommands`, `debug`.
  The link opens only when the engine asks. While a world is joined the header's saves say "Saved by the world".
  `window.orthrosMmo` (`link`, the engine's last debug `state`, `command(text)`) is what `tools/re3/mmo-check.mjs` — two
  players in one Chromium, `tools/with-browser-slot.sh node tools/re3/mmo-check.mjs --url <server> --scenario all` —
  drives.

### The engine, built from source

The engine is Orthros' public fork of reVC, `github.com/Lomchat/reVC`, branch `orthros` (forked from
`mrxenginner/reVC` at `a26fff4`, the owner's choice — D099), with its librw submodule from `github.com/Lomchat/librw`,
branch `orthros`: the browser build is defined there (`src/CMakeLists.txt`, `cmake/EmscriptenDeps.cmake`,
`src/skel/orthros_*`; the fork's README, "Browser build"). `tools/re3/build.sh` builds it from the commit pinned in
`tools/re3/lock.json` (`d0f8957`, its submodules too) in the pinned image `emscripten/emsdk:4.0.23`, without network.
Emscripten's SDL2 and mpg123 ports come from a cache made once (`data/engines/src/emscripten-4.0.23-cache`, the
archives checked against the lock). Two builds give the same `revc.mjs` and `revc.wasm` (the pinned commit's time is
the build time; checked 2026-10-19 and 2026-10-20): the script refuses one that differs from the lock. A release holds
`engine/revc.mjs` and `engine/revc.wasm` (3.8 MiB), `gamefiles/` (the sources' own game files: updated `TEXT/*.gxt` with
the strings of reVC's new menu options, controller button textures, `neo/` tables, `data/freeroam_miami.scm`,
`gamecontrollerdb.txt`), `notices/` and `release.json`.

A build may add patches of its own (`lock.json` "patches": `[repository, file]`, `tools/re3/patches/`, applied to a
copy before the build; their digests in `release.json`). `revc-web-e312f97-r2` and `-plus-r2` add
`librw-webgl-samples.patch` (2026-10-23): librw asked SDL for `1 << level` samples, so the menu's anti-aliasing off
(level 0, one sample — no multisampling on a desktop GL context) became Emscripten's `EGL_SAMPLES = 1`, a WebGL context
with `antialias: true`: every frame drawn 4x multisampled (Chrome's count), resolved at each of the colour filter's
copies of the screen and at each present, whatever the player chose. With the patch only a count above one asks for
it (the menu's levels 1-3 still do: checked with `MultiSampling=2`, the context then 4x). Measured (scratch servers,
the same machine, runs alternated, headless Chromium, `perf.mjs --car GETTHEREFAST --seconds 20`): drawn (`--gl
swiftshader`), 4.6 and 5.5 frames shown a second with r1, 24.1 and 19.8 with r2 (frame gaps p50 167 → 33-50 ms);
`--gl discard`, 15.4 and 12.9 → 16.5 and 17.5; the bench suite's `revc-drive` (`--gl-discard`, two runs each) intro
16.8 / 19.0 → 19.4 / 21.4, on foot 18.6 / 18.4 → 22.8 / 22.2, driving 19.0 / 19.2 → 16.0 (638 ms of data waits) /
21.9 frames a second, its GPU timer p50 53 → 46-48 ms driving. On a GPU the multisampled buffer is four times the
color and depth memory and bandwidth of every draw, plus the resolves — the integrated GPUs' limit.

`revc-web-e312f97-r3` and `-plus-r3` add `revc-lazy-sfx.patch` (2026-10-27) on top of r2's: the effects bank (15 MB of
`Audio/sfx.RAW`) is no longer read whole at the audio's start but each sample on its first play, when its bytes are in
the page — else that play is skipped and the bytes fetched (docs/slow-network.md "A sound bank read sample by sample":
the rules, and the launch set's reset that goes with the release). Built and pinned at their install (lock.json lists
them with empty `files` until then: build.sh prints the digests to pin).

`revc-web-e312f97-r4` and `-plus-r4` add `revc-fuzzy-stream-seek.patch` (2026-10-27) on top of r3's: a streamed MP3 or
ADF (the radio stations, the ambiences) is opened with `MPG123_FUZZY` in the browser build, so a seek jumps to its
byte estimate instead of reading every frame from the file's start (docs/slow-network.md "A radio tuned at its
position": the rules, and the learned order's reset that goes with the release). Pinned at their install, as r3.

`revc-web-e312f97-plus-r5` adds `revc-orthros-garage.patch` (2026-11-29) on top of `-plus-r4`'s: Orthros' edition's
GARAGE (D137, "Orthros' modified Vice City" below), all under `ORTHROS_EXTRAS` — the reVC card keeps r4 (the patch
changes nothing without the option). Nothing it changes is read at the start: no learned order or launch set reset.

`revc-web-e312f97-plus-r6` adds `revc-orthros-garage-grid.patch` (2026-11-29) on top of `-plus-r5`'s: the garage's
grid of cards (the GARAGE bullet below), installed the same day at the owner's request. Nothing read at the start
either.

`revc-web-e312f97-plus-r7` adds `revc-orthros-cards.patch` (the garage's grid as the shared cards module, the garage
unchanged on it) and `revc-orthros-dressing.patch` (the DRESSING code) on top of `-plus-r6`'s (2026-11-29). Checked as
built with `mmo-check --scenario vehicles,dressing` (93 s, 16/16).

`revc-web-e312f97-plus-r8` adds `revc-orthros-inventory.patch` (the inventory on I, with the shared weapon figures
`orthros_weapons`) on top of `-plus-r7`'s (2026-11-29). Checked as built with `mmo-check --scenario inventory --admins`
(61 s: a weapon dropped by A, seen and taken by B).

`revc-web-e312f97-plus-r9` adds `revc-orthros-arsenal.patch` (the ARSENAL code; `orthros_weapons` the one weapons
module of the arsenal and the inventory) on top of `-plus-r8`'s (2026-11-29). Checked as built with `mmo-check
--scenario arsenal,inventory --admins` (96 s, 16/16).

`revc-web-e312f97-plus-r10` adds `revc-orthros-teleport-map.patch` (the teleport's map view, `orthros_map`; the pause
menu's map tiles drawn by `DrawMapTiles`, taken out of `PrintMap`) on top of `-plus-r9`'s (2026-11-29). Checked as
built with `mmo-check --scenario freeteleport` (239 s, most of it two teleports drawn at under a frame a second here).

`revc-web-e312f97-plus-r11` adds `librw-clear-depthmask.patch` (in vendor/librw: `clearCamera` puts back the depth
mask GL really has — `oldGlState.depthMask` —, not the one asked: the cards' pictures after the first of a frame were
drawn without writing depth, a skin's back over its face) and `revc-orthros-dressing-fix.patch` (DRESSING's cards
1.3 times larger) on top of `-plus-r10`'s (2026-11-29). Checked as built with `mmo-check --scenario dressing` (119 s,
the grid photographed before any hover: the faces right).

`revc-web-e312f97-plus-r12` adds `revc-orthros-cards-scroll.patch` (every cards grid scrolled to the pixel and glided
in real time, its lines cut at the area's edges by a GL scissor) on top of `-plus-r11`'s (2026-11-29). Checked as built
with `mmo-check --scenario scroll` (217 s, 9/9).

`revc-web-e312f97-plus-r13` adds `revc-orthros-keys.patch` (Orthros' windows on keys read by their place — 0 help,
1 garage, 2 dressing, 3 arsenal, 9 teleport, Tab the inventory and its map —, the typed words gone, the game's Action
moved from Tab to E) on top of `-plus-r12`'s (2026-11-30). Checked as built with `mmo-check --scenario freekeys`
(165 s, 10/10, an AZERTY's 1 among them).

`revc-web-e312f97-plus-r14` adds `revc-orthros-cards-still.patch` (still cards in every grid — the garage's list view
still turning —, what is special under each garage card, the weapon carried of each kind in ARSENAL, the brass
knuckles in its melee tab) on top of `-plus-r13`'s (2026-11-30). Checked as built with `mmo-check --scenario
vehicles,arsenal` (224 s of scenario, 14/14).

`revc-web-e312f97-plus-r15` adds `revc-orthros-speedometer.patch` (the speedometer in the HUD; the speeds' unit in one
place for it and the garage) on top of `-plus-r14`'s (2026-11-30). Checked as built with `mmo-check --scenario
speedometer` on a saturated machine (load 21, under a frame a second): none on foot, 0 at a stop, the Display entry
off and on, the boat followed; the driving checks missed their 8 % (the figure shown a frame older than the speed read
while accelerating) and the exit was not over in time — the same source passed 18/18 just before on the session's run.

`revc-web-e312f97-plus-r16` adds `revc-orthros-godmode.patch` and `revc-orthros-render-distance.patch` (the GODMODE
code; the draw distance to 3) on top of `-plus-r15`'s (2026-11-30), with the version's new `re3.defaults` and
`re3.unchosen` (draw distance 3, islands high, 4x anti-aliasing). Checked by the session's `mmo-check --scenario
godmode --admins` on the same tree (23/25 at a tenth of a frame a second: the two misses its waits, every check passed
in at least one run) and `--scenario render`.

`revc-web-e312f97-plus-r17` adds `revc-orthros-cards-search.patch` (the grids' search field, the cards' API version 4)
on top of `-plus-r16`'s (2026-11-30). Checked by the session on the same tree: `mmo-check --scenario
freekeys,freevehicles,freearsenal,freesearch` 40/40, `freesearch` 15/15, `vehicles,dressing,scroll,arsenal,search`
46/46 with two players.

`revc-web-e312f97-plus-r18` adds `revc-orthros-cards-hover.patch` (the card under the mouse selected and lit again,
the cards still; API version 5) on top of `-plus-r17`'s (2026-11-30), rebased on the search's at the merge.

`revc-web-e312f97-plus-r19` adds `revc-orthros-vext-move.patch` (Vice Extended's crouch, climbing and moves on foot,
its surface swimming over Orthros' swimming; `gamefiles/anim/orthros_move.ifp`; its credits in the release's
`notices/ViceExtended-movements.md`) on top of `-plus-r18`'s (2026-11-30). Checked by the session on the same tree
(`freemove` 15/15, `freeswim` 14/14, `move,swim` 17/17 with two players).

`revc-web-e312f97-plus-r20` adds `revc-orthros-vext-other.patch` (Vice Extended's free aim and aiming on the move,
drive-by, first person, its menus and keys, the GPS; `gamefiles/anim/orthros_vext.ifp`; its credits in
`notices/ViceExtended-aiming.md`) on top of `-plus-r19`'s (2026-11-30). Checked by the session on the same tree (`aim`
13/13, `vext` 15/17 and `freevext` 7/8 on plus-r19's base: the heavy weapons' aimed walk and the drive-by's shot
missed at times, fixed next). Not installed alone: as built, `freemove` passed 11/14 on it (standing up after
a roll and the low ledge's climb missed, under a third of a frame a second; the cause and its fix:
`revc-orthros-vext-move-fixes.patch`, below).

`revc-web-e312f97-plus-r21` adds `revc-orthros-mods.patch` (Orthros' mods: `data/orthros/mods.dat` and its archives
before `gta3.img`, the garage's and the dressing's added entries from data files, unknown handling names, own wheels,
raised limits — "Mods of Orthros' Edition" below) on top of `-plus-r20`'s (2026-11-30); the version's files from
`tools/re3/mods.py build` (`data/installers/vice-city-mods/build/2026-11-30/`) installed with it.

`revc-web-e312f97-plus-r22` adds `revc-orthros-special-vehicles.patch` (the planes flown — biplane, Shamal, Hydra with
its vertical take-off and rockets, San Andreas' Dodo — and the six-wheeled quad, `orthros_aircraft`) on top of
`-plus-r21`'s (2026-11-30); the version's files from `build/2026-11-30-r21-specials/` (the mods' and the
`special-vehicles.json` fragment's, `models/orthros/specials.img`). Checked by the session on the same tree
(`freeplanes` 12/12, `quad` 7/7, `freesaves` 17/17).

`revc-web-e312f97-plus-r23` adds `revc-orthros-vext-fixes.patch` (the heavy weapons' aimed walk with Vice Extended's
upper-body firing poses, its free camera on as in Vice Extended — the owner's choice on 2026-11-30: everywhere, no
option —, the drive-by aimed with the mouse) on top of `-plus-r22`'s (2026-11-30), with `src/web/escape.js` keeping
Alt's default from the browser. Checked by the session (`vext` ×6, the drive-by's shot hitting B in every pass that
reached it; `freevext` 9/9). As built: `freeplanes` 11/11 under the free camera; `freemove` still 11/14 as on
`-plus-r20` (standing up after a roll, the low ledge), given back to the session.

`revc-web-e312f97-plus-r24` adds `revc-orthros-key-positions.patch` (the controls read by the keys' places, below) on
top of `-plus-r23`'s (2026-11-30), with the page's `src/web/keyboard-layout.js` (the server restarted before it).

`revc-web-e312f97-plus-r25` adds `revc-orthros-vext-move-fixes.patch` (a crouch or jump key pressed during a roll kept
and standing the player up at its end — Vice Extended's rolls chain while the keys are held) on top of `-plus-r24`'s
(2026-11-30). Checked by the session on the same tree (`freemove` 15/15 twice, `freevext` 9/9).

`revc-web-e312f97-plus-r26` adds `revc-orthros-more-cars.patch` (86 vehicles more: roles and patrols, wheels under
`wheel_*_dummy`, 256 handlings, `NUMCOLMODELS` 5000 — "More cars" below) on top of `-plus-r25`'s (2026-11-30); the
version's files from `build/2026-11-30-r23-more-cars/` (the mods', the special vehicles' and the more cars'
fragments: 146 vehicles added, the garage's 246).

`revc-web-e312f97-plus-r27` adds `revc-orthros-new-weapons.patch` (52 weapons: types 48 and up, each behaving as a base
weapon, models 6500-6699, `data/orthros/weapons.dat`; ARSENAL's 85) on top of `-plus-r26`'s (2026-11-30); the
version's files from `build/2026-11-30-r26-weapons/` (the recipe's four fragments; `mods.py` refuses a model number,
name or dictionary twice).

`revc-web-e312f97-plus-r28` adds `revc-orthros-vext-tuning.patch` (Vice Extended's tuning: the garage's third view,
body parts on its 13 cars, wheels on any car, engine, brakes, suspension, armour, bulletproof tyres, hydraulics; random
parts in the traffic; replicated, kept by the game's garages) on top of `-plus-r27`'s (2026-11-30); the version's
files from `build/2026-11-30-r27-tuning/` (the `vext-tuning.json` fragment, models 7000-7057).

`revc-web-e312f97-plus-r29` adds `revc-orthros-vext-rest.patch` (the rest of Vice Extended, a first lot: its police —
seen, hidden, searched, lost —, its 91 wanted paths in the release's `gamefiles/data/vext/`, AI and headshots, eight
cheats in HELP, the regeneration, the army's tanks firing, the pause map's collectibles) on top of `-plus-r28`'s
(2026-11-30). Checked as built: `freerest` 11/11, `freesaves` 16/16.

`revc-web-e312f97-plus-r30` adds `revc-orthros-cards-collections.patch` (the grids' favourites, extensions' badges and
filter, the garage's kinds by type, notes true of each vehicle) on top of `-plus-r29`'s (2026-11-30); the version's
files from `build/2026-11-30-r30/`, made by `mods.py build` from the recipe once both the models' fixes ("the added
vehicles read as the game reads them") and the kinds and extensions were merged: 146 added vehicles read with nothing
wrong. Checked as built: `freecollections` 21/21, `freesaves` 16/16.

`revc-web-e312f97-plus-r31` adds `revc-orthros-cards-equipped.patch` (green for what the player has — the inventory's
weapons, the outfit worn, the parts fitted, the vehicle he is in —, the selection a pink frame on a lighter ground; the
weapons' notes blue under their cards; the planes made ahead of the player on a clear place, the runway gone; the four
added dildos hidden by `weapons.dat`'s `hidden=1`) on top of `-plus-r30`'s (2026-11-30); the version's files from
`build/2026-11-30-r30-equipped/`. Checked as built: `freeequipped` 9/9, `freeplanes` 11/11, `freesaves` 16/16.

`revc-web-e312f97-plus-r32` adds `revc-orthros-vext-rest2.patch` (Vice Extended, the rest's second lot: its vehicles'
lights and indicators — Z, X, Y by place —, distant lights, particles, the PC keys' icons drawn with the player's
letters, the radio logos, the sights, the four VE vehicles 7100-7103, the police WinterGreen, the story's autosave) on
top of `-plus-r31`'s (2026-11-30); the version's files from `build/2026-11-30-r31-vext-rest2/` (valid only with an
engine holding this patch: 49 paint materials a colour). Checked as built: `freelights` 13/13 (640 x 360; at 1280 x 720 the machine's load left the
page a frame every half minute and three of its waits short), `freesaves` 16/16, `freeequipped` 8/9 (the green Sabre
photographed, the other cards' pictures not made in time).

`revc-web-e312f97-plus-r33` adds `revc-orthros-vext-rest3.patch` (Vice Extended, the rest's third lot: its photo mode on
P — the picture downloaded by the page —, its pedestrians' colours over the game's own — `vext-peds.json` —, its pad
icons; the text renderer's token at a string's end read right) on top of `-plus-r32`'s (2026-12-01); the version's
files from `build/2026-11-30-r32-vext-rest3/`. Checked as built (640 x 360): `freephoto` 11/11 on a second run (the first's W moved the
camera 3 cm in the frames it got), `freesaves` 16/16.

`revc-web-e312f97-plus-r34` adds `revc-orthros-story-save-anywhere.patch` (the story's pause menu's "Save Game" — the
free mode's own entry —, refused in a mission, with stars, in a vehicle, indoors, in a fade; the player back at his
place, the save files' format unchanged) on top of `-plus-r33`'s (2026-12-01); no change to the version's files. Checked
as built (640 x 360): `storysaveanywhere` 9/9, `freesaves` 16/16.

`revc-web-e312f97-plus-r35` adds `revc-orthros-water-loadmenu.patch` (the far water's texture set to repeat before it is
bound — it took the last texture's clamp: a pink, black or olive sheet "under some conditions" —; the start menu's one
path — Continue, New Game: story or free, Load and Delete with a story/free selector, Multiplayer —, the free mode's
own page gone) on top of `-plus-r34`'s (2026-12-01); no change to the version's files. Not installed: as built, `loadmodes` 5/5,
`freewater` 4/4, but `freesaves` 16/17 after `loadmodes` on the same account ("Continue" took another save than the
last played), the test's own fault: its main menu row chosen one row low — `mmo-check`'s `mainMenuRow` reads the cursor
first now; the engine's Continue compares the saves' own time stamps.

`revc-web-e312f97-plus-r36` adds `revc-orthros-native-map-pictures.patch` (a vehicle's parts past the 32 the garage's
table held — Vice Extended's lights, up to 56 — no longer written past it: the GARAGE scrolled to its end crashed at
its closing; every card's picture surveyed, `cardssurvey`) on top of `-plus-r34`'s (2026-12-01; not `-plus-r35`'s,
pinned not installed). `revc-web-e312f97-plus-r37` is `-plus-r35`'s thirty-seven and that patch; installed with
`build/2026-12-01-r34-native-map/` (the game's own radar, map and their icons back: Hud and Map's tiles, the menu map
made from them and the radar icons of the Remastered HUD out of the recipe; the spiked bat's stray vertices dropped). Checked as built (1280 x 720): `freepictures` 10/10
(the garage scrolled to its end and closed), `freemap` 7/7, `freesaves` 17/17; `loadmodes` stopped at the load's
confirmation, "Yes" chosen, its last Enter lost (45 fps then: the test's key timing).

`revc-web-e312f97-plus-r38` adds `revc-orthros-more-weapons.patch` (Orthros' thrown weapons colliding as their base
weapon's projectile — the RGD-5, the remote charges went through the ground —) on top of `-plus-r37`'s (2026-12-01),
with 19 more weapons from the data (types 100-118, models 6552-6570; icons drawn in the game's style by `weapons.py`):
`build/2026-12-01-r35-more-weapons/`. Checked as built: `moreweapons` 10/10 (two players), `freenewweapons` 14/14,
`freesaves` 17/17.

`revc-web-e312f97-plus-r39` adds `revc-orthros-boats.patch` (the added boats' engine sounds, a boat in the Predator's
role a police boat, a boat whose animations are a bike's ridden astride; model numbers to 7400) on top of
`-plus-r38`'s (2026-12-01), with thirteen boats (`boats.json`, 7300-7312: GTA V's Speeder, Jetmax and police Predator,
GTA IV's Squalo, Floater, Dinghy and Reefer, a police Reefer, a jet-ski, a yacht, the Cartagena Delight, SA's Launch,
LCS' ferry): `build/2026-12-01-r38-boats/`. Checked as built: `freeboats` with the jet-ski 7/7 and with GTA V's Jetmax 7/7, `freesaves`
17/17 (one of the jet-ski's driving photographs black: the camera close behind the rider, to look at).

`revc-web-e312f97-plus-r40` adds `revc-orthros-parachute.patch` (San Andreas' parachute: given leaving an aircraft in
flight or falling over 18 m, opened on Fire or at 35 m, steered, landed, dropped over water; the model numbers' limit
to 8000; a model read by `MODELFILE` — in no CD image — never streamed out) on top of `-plus-r39`'s (2026-12-01), with
`build/2026-12-01-r39-parachute/` (`parachute.json`, objects 7200-7201, `gamefiles/anim/orthros_para.ifp`). Checked as built:
`freepara` 17/17, `freesaves` 17/17, `freetune` 9/9 (a first `freepara` and `freesaves` lost their browser to the
server's earlyoom, another project's build filling the memory).

`revc-web-e312f97-plus-r41` adds `revc-orthros-jetpack.patch` (San Andreas' jetpack: ARSENAL's "Others" card and
`ROCKETMAN`, flown with the game's controls by place, one-handed weapons aimed in flight, taken off with F — set down
on the ground, the parachute taking over past 18 m —, replicated; its animations made here, `tools/re3/anims/jetpack.py`)
on top of `-plus-r40`'s (2026-12-01), with `build/2026-12-01-r40-jetpack/` (`jetpack.json`, model 7600). Checked as
built: `freejetpack` 19/20 (its last wait, the sea, missed at 0 fps — the photograph shows him in the water, the
flames out), `freesaves` 17/17; the session's `jetpack` with two players 10/10.

`revc-web-e312f97-plus-r42` adds `revc-orthros-places.patch` (houses and interiors from data — `data/orthros/places.dat`
written by `tools/re3/places.py`: doors with the game's pink marker, interiors, safehouses with their save point and
icons, the teleport map's "Places"; all bought in the free mode, for sale in the story, open in the shared world; a
collision past 55,000 bytes read into a buffer of its size) on top of `-plus-r41`'s (2026-12-01), with
`build/2026-12-01-r41-places3/` (`places.json`, models 7500-7566; DXT sides kept multiples of 4 by
`rwfiles.texture_resized`). Checked as built: `freeplaces` 24/24, `freesaves` 17/17, `freevehicles` 12/12.

`revc-web-e312f97-plus-r43` adds `vendor/librw`'s `librw-im3d-vao.patch` (the 3D immediate draws bound their own VAO —
they read the last 2D sprite's vertices past their buffer since the VAOs were enabled: the pink, black or green far
water, shadows, wakes, tyre marks —; `setAddressU/V`'s cache test the right way) on top of `-plus-r42`'s (2026-12-01); no
change to the version's files. Checked as built: `freewater` 5/5 (no draw reading past its buffers), `freevehicles`
12/12, `freesaves` 17/17. The six planes of `planes.json` (7700-7705) were installed on it as data only
(`build/2026-12-01-r43-planes/`).

`revc-web-e312f97-plus-r44` adds `revc-orthros-boats-waterline.patch` (the added boats' water masks — each hull's
outline 0.3 m over its waterline, computed by `mods.py`'s `boat_water_mask` into `vehicles.dat`, drawn by
`CBoat::RenderWaterOutPolys` as the game's own rectangles) on top of `-plus-r43`'s (2026-12-01), with
`build/2026-12-01-r43-boats-mask/` (the jet-ski raised; the waterline check). Checked as built: `freewaterline` (the police Reefer, the
Yola) 5/5, `freesaves` 17/17.

`revc-web-e312f97-plus-r45` adds `revc-orthros-jetpack-aim-swim.patch` (the jetpack's side keys a step aside, every
weapon aimed and fired in flight with Vice Extended's aim — the rocket launcher on the shoulder, its recoil —; the swim
three times faster, its animations sped up with it) on top of `-plus-r44`'s (2026-12-01); no change to the version's
files. Checked as built: `freejetpack` 23/23 (a step aside, the M4 aimed and fired in flight, a rocket from the
shoulder, a grenade), `freesaves` 17/17; the session's `swim` with two players 11/11 at the crawl's 7.8 m/s.

`revc-web-e312f97-plus-r46` adds `revc-orthros-islands.patch` (Extended Features' islands alive — Oleta, Brooks Town,
the Everglades, Gun Cay, the Leaf Links estate —: their car, pedestrian and boat paths made from their geometry by
`tools/re3/islands.py` and `islands_paths.py`, 28 joins to the city read as data, radar tiles painted in the game's
style, the menu map widened; the limits raised: models 8,300, buildings 13,000, path nodes 14,000) on top of
`-plus-r45`'s (2026-12-02), with `build/2026-12-01-r45-islands/` (+30 MB compressed, streamed). Checked as built:
`freeislands` 20/23 (no car near the player on Brooks Town, the Everglades and the estate: their traffic, sparse, given
back), `freesaves` 17/17, `freevehicles` 12/12.

`revc-web-e312f97-plus-r47` adds `revc-orthros-ini-visible.patch` (the bindings' names one short since Vice Extended's
actions — a comma missing in `iniControllerActions`: the last read past the list at every save and start — put right,
the settings' file read and written whatever it holds; a view's lists growing when full instead of the islands' 5,000)
on top of `-plus-r46`'s (2026-12-02); no change to the version's files. Checked as built: `freeini` 11/11, `freelists` 9/9, `freesaves` 17/17.

`revc-web-e312f97-plus-r48` adds `revc-orthros-islands-traffic.patch` (the off-screen car made at 36 m, inside the
40 m it is removed at — it never lived —, the random draws among the nodes in the player's reach: the islands' sparse
roads served, the city a little busier near the player) on top of `-plus-r47`'s (2026-12-02); no change to the
version's files. Checked as built: `freeislands` 22/25 at 0-1 fps (Brooks Town: 2 cars there, none moving in the
sampled window; the Everglades and the estate none near — the session's four passes 25/25 each), `freesaves` 17/17.

`revc-orthros-islands.patch` (2026-12-01, not yet a release: after `-plus-r45`'s patches, checked on a fresh copy) adds
the islands ("The islands": Extended Features' new lands — their zones, names and population from data, their paths'
joins to the city, the game's boats' nodes their land covers switched off, the saves holding the game's nodes only, the
pause menu map's extent from data, a streamed collision past 55,000 bytes read in place, the limits they need), with
`build/2026-12-01-r45-islands/` (`islands.json`, models 8000-8179).

`revc-orthros-islands-traffic.patch` (2026-12-02, not yet a release: after `-plus-r47`'s forty-eight patches, checked on
a fresh copy of the pinned sources; first written after `-plus-r46`'s) gives the islands their traffic ("The islands",
**Traffic**): the random cars made out of sight near the player within the range they are removed past (36 m), not on
its edge — on it, none was ever made —, and their place drawn among the car nodes within reach of the player, not among
the whole map's; the debug state's `traffic` (the random vehicles, the number wanted, how far). No change to the
version's files.

`revc-orthros-vext-tuning.patch` (2026-11-30) applies after `-plus-r27`'s twenty-nine patches (checked on a fresh copy
of the pinned sources; first written over `-plus-r25`'s, rebased on the more cars' and the new weapons' — their
`MODELINFOSIZE` and its own, 7100): Vice Extended's tuning ("Vice Extended's tuning" below), under its own macro
`VEHICLE_MODS` (`core/config.h`, Orthros' edition only). Its code merged three ways as `revc-orthros-vext-other.patch`'s (`tools/re3/vext/punifdef.py`, its other macros
undefined): the `vm_` frames in `CVehicleModelInfo`'s node table (never collapsed), `CAutomobile::SetUpgrade`,
`RemoveUpgrade`, `SetWheels` and `TrySetRandomCarMod` (from its `IMPROVED_VEHICLES` block, without its window tint, its
colours and its supercharger), its parts' damage (hidden with a bonnet torn off, their damaged models after a hit), its
settings' physics (`cTransmission::CalculateDriveAcceleration`'s added acceleration, the brakes' added deceleration, the
suspension's force, the armour dividing collision and weapon damage, the hydraulics on any car and the camera with
them), the traffic's and the car generators' random parts. Orthros' own: `src/extras/orthros_tuning.h/.cpp` (a car's
tuning as one code of 29 bits, the parts painted in their car's colours, the stored cars' and the shared world's bits,
the state key `tuning`, the test commands `tuneset`, `tunecode`, `tunerandom`, `tunestore`), the garage's third view
(`orthros_garage.cpp`'s `tuneCards`), `MODELINFOSIZE` 7100 and `SIMPLEMODELSIZE` 3949 (the parts and new wheels at
7000 - 7057, past the weapons' 6500 - 6699), `CStreaming::RemoveAllUnusedModels` leaving them loaded (Vice Extended's: they are no image's, loaded once at the
start — the game emptied them at a game's start, and no part could be put on), `CStoredCar`'s padding named
(`m_nOrthrosTuning`), its credits `notices/ViceExtended-tuning.md`. Nothing more read at the start without the mods'
tuning files (no part offered then). Checked on dev builds (scratch server, SwiftShader at 0-9 frames a second, 640 × 360) with the whole mods'
folder `data/installers/vice-city-mods/build/2026-11-30-r27-tuning/`: `mmo-check --scenario freetune` 10/10 in 265 s (a
Sabre's spoiler and wheels put on by clicks on their cards, the spoiler taken off, stored and made again with its tuning),
`--scenario tune --admins` 9/9 in 43 s (B sees A's parts on its car's copy, then without the spoiler), `freesaves` 17/17
in 179 s; `data/proof/vice-city-vext-tuning-2026-11-30/`.

`revc-orthros-vext-rest.patch` (2026-11-30) applies after `-plus-r28`'s thirty patches (checked on a fresh copy of the
pinned sources): the rest of Vice Extended that works without its `main.scm` (the game's own script stays: the free
mode, its 100 % save and the shared world depend on it), a first lot — its police, AI, cheats and fixes ("Vice
Extended" below) —, under its own macros `IMPROVED_TECH_PART`, `WANTED_PATHS` and `NEW_CHEATS` (`core/config.h`,
Orthros' edition only), merged three ways as `revc-orthros-vext-other.patch`'s (`tools/re3/vext/punifdef.py`), the
hunks naming the macro kept. Of `IMPROVED_TECH_PART`'s 280 blocks, those left out: its larger draw, LOD and spawn
distances and its densities (the frame rate), its screenshot gallery and photo saving (no folder in the browser), its
sprints and their speeds (Orthros' own, `orthros_move.cpp`), the engine cut while the exit key is held (the exit
key's meaning changed), the menu's Back on release (the page's Escape), the sniper's trail, the ped zoom distances, the
teargas' particles and the reload's sound (Orthros' weapons) and its new radar icons (made by its script: with the
game's, a property for sale would show a business). Its `features.ini`: the health back up to half and the army's
tanks firing on (`orthros_vext.cpp`; the tank's turret no longer turned by the player's keys when the army drives
it). Orthros' own: `OrthrosVext::LoadWantedPaths` (its 91 paths, `gamefiles/data/vext/wanted_paths.ipl`, read after the
game's levels), the pause menu map's overlays (`DrawMapCollectibles`, `MapCollectiblesInput`; their icons
`gamefiles/models/orthros_vext.txd`, drawn for Orthros by `tools/re3/vext/map_icons.py`), its eight cheats in HELP's list
(AIRWAYS and BIGHEADS world cheats in the shared world: docs/mmo.md §14), what MSVC let Vice Extended write and clang
does not (a temporary for a line of sight's point, a macro given more arguments, a void in a `?:`), a path node read
only when found, its paths' numbers checked; its credits `notices/ViceExtended-rest.md`. Not in this lot (each a later
step): the rest of its rendering (distant lights, YCbCr, photo mode, mirror, outer space), its icons and sights, its
vehicles (`IMPROVED_VEHICLES`/`_2`, the Bryx lights, its new vehicles), its pedestrians' variations. Checked on dev builds (scratch server, SwiftShader at 0-60 frames a second, 640 × 360) with the
version's files of `build/2026-11-30-r27-tuning/` (no mods' change in this lot): `mmo-check --scenario freerest` 12/12
in 66 s (alone, the free mode: the 91 paths read; in the mansion two stars, five cops, hidden from them, then lost — the
stars gone; the eight cheats' five toggles on and off, AEZAKMI keeping the stars away; the health from 20 back up; the
map's overlays, a package and a rampage put near counted), `freesaves` 16/16; `data/proof/vice-city-vext-rest-2026-11-30/`.

`revc-orthros-vext-rest2.patch` (2026-11-30) applies after `-plus-r29`'s thirty-one patches, after `-plus-r30`'s
thirty-two and after `-plus-r31`'s thirty-three (checked on fresh copies of the pinned sources): the rest of Vice Extended, a second lot — its vehicles and lights, its icons and sights, its distant
lights, the story's autosave ("Vice Extended's vehicles, lights and icons" below) —, under its own macros
`IMPROVED_VEHICLES`, `IMPROVED_VEHICLES_2`, `EX_VCPD_WINTERGREEN`, `EX_RADIO_ICONS`, `EX_WEAPON_SIGHT` and
`EX_DISTANT_LIGHTS` (`core/config.h`, Orthros' edition only), merged three ways as the first lot's (the hunks naming the
macro kept; the blocks caught in a merge conflict grafted after the line before them in Vice Extended's file). Left out of
them: its mod garage's colours, window tint and supercharger (its third and fourth colours too: the game's script,
garages, saves and the shared world know two — a model's third and fourth paint take the first two; the garages' 40-byte
record unchanged), the mirror mode's turn of the turn signals, its button icons beyond re3's (their tables' arity), the
weapon.dat column of its sights (each gun's sight by its slot instead — Orthros' added guns too —: the game's files are
not changed). Its `particle.cfg` (its five smaller particles' lines, the last one's name joined to its first number:
separated) and its `particle.txd` (its headlights' texture in two parts) replace re3's among the release's game files.
Orthros' own: the shared world's copies taking their owner's turn signals (`VF_SIGNAL_LEFT`/`RIGHT`: docs/mmo.md §15),
any bike playing the police's part getting the VCPD WinterGreen's code (`CBike::IsPoliceBike`, the mods' 6007 given that
role), the radio logos made lighter (`tools/re3/vext/radio_icons.py`: 128 × 128 DXT5, 200 KB for its 3 MB), the sights and
the key icons drawn for Orthros (`tools/re3/vext/weapon_sights.py`, `key_icons.py`: Vice Extended's are not in its sources),
the key icons' token in the help texts (`~$<name>~`, the key's place named as the player's keyboard names it: `CFont`'s
`DrawKeyIcon`), the distant lights' cost measured (the state's `vext.distantLights`), the story's autosave
(`OrthrosVext::MissionPassed`/`ProcessAutosave`, `AUTOSAVE_SLOT`: Vice Extended asks for it from its own script); its
credits `notices/ViceExtended-vehicles.md` and `ViceExtended-icons.md`. Not ported: its YCbCr correction (off in Vice
Extended too; on the game's frames it lifts the blacks — a car's tyres grey — and lowers the contrast for a little more
colour: `data/proof/vice-city-vext-rest2-2026-11-30/ycbcr-compare.png`), its photo mode and its pedestrians' variations
(`revc-orthros-vext-rest3.patch` since). The mods' folder with its vehicles: `build/2026-11-30-r31-vext-rest2/` (main's recipe after `-plus-r31`'s
merge; the `-r29-` and `-r30-vext-rest2/` ones, built before, superseded; its paint check lets a model have 49 materials
of each colour, Vice Extended's tables: that folder is for a release with this patch). Checked on dev builds (scratch
server, SwiftShader at 0-18 frames a second, 640 × 360) with the `-r30-vext-rest2/` folder (the same vehicles): `mmo-check --scenario freelights` 13/13 in 415 s
(alone, the free mode: the help text's key caps, the radio logos, the pistol's sight; at night the distant lights,
0.22 ms a frame on average, 0.79 at worst; Vice Extended's Admiral's lights and steering wheel, Z/X/Y; the traffic
signalling a turn; its Perennial II and Manchez; the WinterGreen a police bike, its siren lights; no autosave there),
`--scenario storyautosave` 6/6 in 199 s (a story game loaded: a mission passed, the autosave waiting while the script
runs a mission, then saved once in its own slot), `freesaves` 16/16;
`data/proof/vice-city-vext-rest2-2026-11-30/`.

`revc-orthros-vext-rest3.patch` (2026-12-01) applies after `-plus-r32`'s thirty-four patches (`-plus-r31`'s and
`revc-orthros-vext-rest2.patch`; checked on a fresh copy of the pinned sources): the rest of Vice Extended, its last lot —
its photo mode, its pedestrians' colours, its pad icons ("Vice Extended's photo mode, pedestrians and pad icons" below)
—, under its own macros `EX_PHOTO_MODE`, `EX_MORE_BUTTON_ICONS` and `EX_PED_VARIATIONS` (`core/config.h`, Orthros'
edition only). Its photo mode is its own file (`extras/PhotoMode.cpp`) and its hooks (the game's process and timer, the
HUD, the streaming around the camera, the sun's angle, the particles and sprites' near plane, the radio's name, the
antennas), with Orthros' changes: opened by P — one of Orthros' window keys, by its place (`WindowKeyDown`; the other
window keys wait while it is open, Tab is its menu's, T its photo's: the shared world's chat stays shut) — or the pause
menu's row (Vice Extended's way, the pad's); its keys' hints drawn with Orthros' key icons (`CControllerConfigManager::
KeyIconTokenOf`, the player's own keyboard's letters; `models/keyicons.txd` gained "m0", the mouse moved); its "clothes"
the dressing's skins, worn by its stand-in only (`OrthrosMmo::Players_StandInModel`: a special slot taken for Tommy's
outfits as a puppet's), Vice Extended's changed the player's own model; the photo the page's download — the canvas's
picture as the frame is drawn, without the photo mode's menu, a PNG named `vice-city-<date>-<time>.png` (`FrameDrawn`:
a browser's game has no folder of its own; the File System Access API would need a folder chosen and granted each time,
OPFS keeps files no one sees outside the page, the clipboard one picture at a time) —; in a shared world, which cannot
pause, the world goes on, the player held still (his controls off: `PLAYERCONTROL_ORTHROS_PHOTO`), the sky's tab left
out (the world's clock and weather are the server's) and the character's (a stand-in posed in a world going on), the
photo mode closed if he is hurt (docs/mmo.md §16); it waits for a fade's end (P refused meanwhile), and loads an
animation's block when its stand-in takes one (Vice Extended loaded every weapon's at once: a long wait while the game's
data streams). A fix of re3's font renderer came with it: a string ending with a token — a key icon alone, its menu's
Q and E — made the renderer step over the string's end and read the next string's header as text (`RenderFontBuffer`;
the photo mode in a shared world crashed there before it — "memory access out of bounds" —, not since). Its pad icons: re3's button dictionaries have their textures (the
d-pad's arrows, select, the sticks); its pad buttons' tables (its two layouts' — `FIRING_AND_AIMING`'s fire on R2 —)
adapted to re3's fifteen-argument macro (`SELECT_ICON`, `DPAD_*`), their five tokens added to the texts' parsers.
Its pedestrians' colours: each new pedestrian of a model whose dictionary has two "remap" textures or more wears the
next one (its "shade" ones on its second material); its dictionaries are one of Orthros' mods
(`tools/re3/mods/vext-peds.json`: 41 of its 80 pedestrians' dictionaries with colours, and its cop's model — the other
39 are HD pedestrians', kept: `fillOnly`, Vice Extended's colours being made for the game's models —, their 8888
colours compressed at their own size: +3.1 MB to the pedestrians' image, 17.9 MB as they were, read when a pedestrian of
that model appears, as the game's are); in a shared world each one's colours by its id. Not ported: its player's
clothes in colours (its own script's) and its photo mode's capture to a folder (its gallery). Credits
`notices/ViceExtended-photo.md`. The mods' folder with its pedestrians: `build/2026-11-30-r32-vext-rest3/` (main's recipe
with `vext-peds.json`; for a release with this patch — an older one shows the game's colours). Checked on dev builds
(scratch server, SwiftShader at a frame a second or less, 640 × 360) with that folder: `mmo-check --scenario freephoto`
11/11 in 152 s (alone, the free mode: three of Vice Extended's cab drivers, each in its next colour; the pad's nine added
icons read; P, the game's time still; Tab, E, S, D: a skin of the dressing on the stand-in; W the camera moved; T a photo
downloaded by the page, a PNG; P again closed; the pause menu's row), `--scenario photo --admins` 4/4 in 122 s (a shared
world: the world going on, A held still, the sky's and character's tabs left out, A hurt: closed), `freesaves` 16/16;
`data/proof/vice-city-vext-rest3-2026-12-01/`.

`revc-orthros-jetpack.patch` (2026-12-01, the owner: "OK pour le jetpack") applies after `-plus-r40`'s forty-one patches
(checked on a fresh copy of the pinned sources; first written and tested over `-plus-r38`'s thirty-nine, then `-plus-r39`'s:
its hooks beside the parachute's, after them): the jetpack ("The jetpack" below, `src/extras/orthros_jetpack.cpp` and
`orthros_jetpack.h`), its card in the arsenal (`orthros_arsenal.cpp`: an item past the weapons' types), `ROCKETMAN`
(`Pad.cpp`, HELP's list), its animations' file `gamefiles/anim/orthros_jetpack.ifp` (in the patch, binary:
`tools/re3/anims/jetpack.py`), its sound (`cAudioManager::ProcessOrthrosJetpack`), its flags in the shared world's
player state, and two checks in the parachute (`orthros_parachute.cpp`: no parachute given while the jetpack is worn, one
ended when it is put on). Its object at 7600 fits the parachute's `MODELINFOSIZE` of 8000 (the mods' folder that has it
must never go with a release before `-plus-r40`, whose table is smaller: the game's IDE loader does not check a number
against it). No game file and no save format changed. The mods' folder:
`data/installers/vice-city-mods/build/2026-12-01-r40-jetpack/` (main's recipe at `-plus-r40` — the boats, the parachute —
and `jetpack.json`; 333 MB, the jetpack 26 KB of it; `2026-12-01-r38-jetpack/` and `-r39-jetpack/`, the same over the
earlier recipes, are superseded). Checked on dev builds (scratch server, SwiftShader at a few frames a second, 960 × 540; the
mods' folder of the same recipe), on `-plus-r40`'s patches and this one: `mmo-check --scenario freejetpack` 21/21 in 789 s
(the card in the arsenal's "Other" tab, SA badge, its picture; clicked: worn, green; Space: off the ground, flames;
let go: hovering; W: forward 9-13 m/s; A: turning; Ctrl: landed, unhurt; F on the ground: laid, walked over: worn again;
F 10 m up: the game's own fall, no parachute; F 40 m up: the parachute takes him, landed unhurt; ROCKETMAN; a pistol
fired in flight; down into the sea: swimming, flames out), `--scenario jetpack --admins` 10/10 in 631 s (B sees it on A's
back, its flames, A's copy where A is with its animations, going along without a jump; A takes it off 40 m up: B sees
the jetpack gone, the parachute on A's copy; A lands unhurt), `freesaves` 18/18 in 188 s; on `-plus-r39`'s, before the
parachute: `freejetpack` 19/19 (taken off 35 m up: the game's fall, 13 points of armour lost — the free mode's game at
100 % has 200 of it, which takes a fall first), `jetpack` 9/9 (35 m: 11 lost), `freesaves` 18/18; `freearsenal` 12/13 —
its melee tab's check reads the cards on the screen, and since D157's 19 weapons the brass knuckles ("Poing américain")
are its 22nd card, under the fold: the test's, not the jetpack's (it touches nothing of the melee tab). Two runs were
lost to the server's earlyoom killing Chromium (15:17, other projects' memory), two stopped by hand under 16 GB free.
`data/proof/vice-city-jetpack-2026-12-01/`. Not yet in a release.

`revc-orthros-jetpack-aim-swim.patch` (2026-12-01, the owner's three wishes) applies after `-plus-r41`'s forty-two
patches (checked on a fresh copy of the pinned sources): the jetpack's left and right a step aside, not a turn, his
heading the mouse's camera's while he moves or aims; every weapon aimed and fired in flight as on foot, Vice Extended's
free aim (`CPlayerPed::ProcessPlayerWeapon` called in flight, Ctrl kept for the descent, a rocket's recoil); the swim
three times as fast — the breaststroke, the crawl, under water —, its strokes played as fast ("The jetpack", "Swimming"
below). No change to the mods' folder. Checked with a dev build of `-plus-r41` + the patch on a scratch server
(headless Chromium, SwiftShader, the machine loaded: 0 to 2 frames a second), with the visible list's bound
`-plus-r42` brings (`revc-orthros-places.patch`: `-plus-r41` itself crashes at Ocean Beach, below): `freejetpack`
(its flight and weapons parts, `MMO_JET_PARTS=fly,weapons`) **17/17** — left a step aside at 6.2 m/s, his heading
unchanged; an M4 aimed (the reticle, `RIFLE_fire`) and fired, three shots (its clip 30 → 27: at 100 % the
ammunition's total never goes down, the checks count the clip); aiming, Ctrl held: down, no shot; the rocket launcher
on his shoulder, aimed, a rocket fired and its recoil; a grenade thrown as the left button is let go —; `swim` (two
players) **11/11** — the crawl at 7.8 m/s, its copy 1.1 m from its owner's last state, its stroke played at its
owner's speed —; `freeswim`: the breaststroke measured at 3.6 to 4.0 m/s (still speeding up to 4.05), its stroke at
1.6 times its pace, the crawl at 7.08 m/s (2.5 times), under water 4.05 m/s, the dive, the rise, a quay climbed; its
beach, sunk car and boats not validated: at Ocean Beach the game ran at nearly no frame a second on the loaded test
machine (its clock still for minutes), as on the first build's runs; `freesaves` passed 17/17 on the first build's run, then stopped at the pause menu's "Save Game" on every later
run — a memory access out of bounds in `SaveINISettings`' INI map —, on `-plus-r41` itself as well (the same test
account): not this patch's, not found. Found on the way: `-plus-r41`
crashes ("null function", `CRenderer::PreRender`) at Ocean Beach — a view there asks more than 4,000 entities of the
game's 2,000-long visible list, written past it over the off-screen list and its count —; `-plus-r42`'s bound (4,000)
stops it, and the cap is reached there (the entities past it not drawn that frame).
`data/proof/vice-city-jetpack-aim-swim-2026-12-01/`.

`revc-orthros-ini-visible.patch` (2026-12-01) applies after `-plus-r46`'s forty-seven patches (`-plus-r45`'s and
`revc-orthros-islands.patch`; checked on a fresh copy of the pinned sources; first written after `-plus-r45`'s):
- **The settings' file, read and written whatever it holds** (`src/core/re3.cpp`, `src/extras/ini.h`): the crash at the
  pause menu's "Save Game" (a memory access out of bounds in `SaveINISettings`) was the bindings' names: since Vice
  Extended's actions a comma was missing in `iniControllerActions` — "UNKNOWN_ACTION" and "PED_WALK" made one name, the
  list one short of the actions —, and every save and every start read the last action's name past the list's end: a
  pointer to whatever the build laid there, another table's text (a stray key in the file) or an address out of memory
  (the crash) — one build crashed, the next did not. The comma is back, checked at compile time (a name for each
  action); a file an earlier build wrote (its merged "UNKNOWN_ACTIONPED_WALK", each later action under the next one's
  name) is read with those names — the player's bindings kept — and written back with the right ones, the stray keys
  out. A binding that names no key (an earlier build's empty "kbd:", a damaged file's) no longer leaves an
  uninitialised key the next save turned into an index past the key names; a value that names none leaves the action
  its defaults, an empty one stays the player's "no key"; a key that would break the list (",", "#", control
  characters, any code without a name) is written "#<code>", the list bounded to its 128 characters. Values no menu
  offers — a language, a radio station, a choice past an option's list, a slider out of its range — give the defaults;
  the reader takes a size it cannot tell as an empty file and reads at most 4 MiB. The page's editor of the same file
  (`src/shared/ini.js`) already took any content: a unit test holds it now (tests/re3.test.js). `initest <case>`
  (?mmotest, docs/mmo.md) writes a made file, reads and writes it as the game does twice, checks it and puts the
  player's own back; `freeini` runs every case: an earlier build's names (Q, Z, Y kept on walk, radar, reload), every
  keyboard code bound and read back (311), bindings of no key, 64 KB of random bytes, 3,000 unknown sections with 8 KB
  values (1.3 MB), a file cut in a line, out-of-range values — **12/12, twice**, the game saving on.
- **A view's lists grow** (`src/renderer/Renderer.cpp`, `src/core/templates.h`, `src/rw/VisibilityPlugins.cpp`): the
  visible list (`-plus-r42` had capped it at 4,000: the rest not drawn) and the off-screen one (the game's 150: the
  entities past it within 30 m not prepared) are `CViewEntityList`s, doubled when full (from 4,000) and kept; the sorted
  lists of transparent things (600, 30 under water, 20 atomics, 20 of the boats) and of the vehicles (40) — full, the
  game left the rest undrawn — grow by blocks as long as their first (`CLinkList`'s `growBy`; the caches stay fixed:
  they evict). No cost but a rare reallocation; their sizes under the debug state's `renderLists`. `NUMVISIBLEENTITIES`
  is the game's 2,000 again for every build — Orthros' lists' first size only —: the cap the islands had raised to
  5,000 is gone; their other limits (13,000 buildings, 5,200 entry infos, 14,000 path nodes, 8,300 models) are the
  map's pools, not a view's lists: none of them bounds these. Measured with
  `freelists` (Ocean Beach toward the city from the sea and the sand, Ocean Drive from 20 m, Downtown from 60 m looking
  south): at most 607 to 688 visible entities, 22 off-screen, the transparent ones within 600 — with the whole map
  loaded (`render island 0`) 452 —; `-plus-r41`'s more than 4,000 (a diagnostic build's count, on the loaded machine of
  that day) are not seen again. The growth itself: `render lists 32` makes every list 32 long, and at the beach they
  grow back — 688 entities in 1,024 (five doublings), 160 transparent things (four blocks) —, the game drawing on.
- `freeswim` whole again: **15/15 in 226 s** — the swim three times as fast, the beach walked out of, the quay, the car
  sunk, a boat boarded from the water and one climbed —; `freejetpack` (its flight) 13/13.
- After `-plus-r46` (the islands' version files, `build/2026-12-01-r45-islands`): `freelists` 10/10 — Oleta from 40 m
  looking south over the island and Vice Point, 513 visible —, `freeini` 12/12, `freesaves` 18/18.
`data/proof/vice-city-ini-visible-2026-12-01/`.

`revc-orthros-more-weapons.patch` (2026-12-01, the owner's "oui, go" for the weapons D149 left out) applies after
`-plus-r37`'s thirty-eight patches (checked on fresh copies of the pinned sources, after `-plus-r35`'s too; first written
over `-plus-r34`'s): an Orthros weapon thrown as one of the
game's — a grenade, a remote charge, tear gas, a molotov — flies with its own model (`ThrownModel`), and that model
had no collision: Orthros' models are made as the IDE's `weap` lines make the game's, with
`CTempColModels::ms_colModelWeapon` (a bounding sphere, no sphere to collide with), the game's thrown ones taking
theirs from `models/coll/weapons.col` (loaded with `default.dat`, before Orthros' models exist: a mods' `COLFILE` cannot
name them). An RGD-5 or a satchel charge went through the ground, walls and peds and went off in the air at its fuse's
end, some 35 m ahead (`moreweapons` before the patch: its blast 32.5 m from B, B unhurt; the game's grenade thrown the
same way 1 m from B; with it, the RGD-5's 0.9 m from B, B hurt by 82.5 as by the game's). `OrthrosExtras::ThrownCollision` (in `LoadOrthrosWeapons`, its base known) gives such a model the
collision of the game's projectile of its base (`MI_GRENADE` for grenades and remote charges, `MI_TEARGAS`,
`MI_MOLOTOV`), shared, not owned. The other weapons are unchanged. The 19 weapons themselves are data (`new-weapons.json`,
`weapons.py`), in the mods' folder `data/installers/vice-city-mods/build/2026-12-01-r35-more-weapons/` (main's recipe,
the same at `-plus-r35` and `-plus-r37`: beside the weapons' files, the game's own map back). Checked on a dev build
(`-plus-r37`'s patches and this one; scratch server, SwiftShader at a few frames a second, 640 × 360) with that folder:
`mmo-check --scenario moreweapons --admins` 15/15 in 184 s (the arsenal's 100 weapons, each added one's card and
picture made, none failed; filtered by Mod, Paranoia 2 and GTA V, photographed; a silenced AKS-74U seen in A's hand by
B, its bullets hurt B; an RGD-5 thrown at B, its blast 0.9 m from B, B hurt; a bayonet's real click hurts B),
`freenewweapons` 15/15 in 185 s, `freesaves` 18/18 in 203 s; earlier on `-plus-r34` with it (`moreweapons` 17/17 in
594 s, `freenewweapons` 15/15, `freesaves` 17/17) and without it (all but the RGD-5's blast);
`data/proof/vice-city-more-weapons-2026-12-01/`. Not yet in a release.

`revc-orthros-parachute.patch` (2026-12-01, the owner: "Parachute vas-y : quand on saute d'un avion ou de très haut,
que ça nous mette en parachute.") applies after `-plus-r39`'s forty patches (checked on a fresh copy of the pinned
sources; first written over `-plus-r37`'s thirty-eight, then `-plus-r38`'s — `revc-orthros-more-weapons.patch` touches
nothing of it —, then rebased over `revc-orthros-boats.patch`, which had raised the same line): the parachute ("The
parachute" below, `src/extras/orthros_parachute.cpp`), its animations' file `gamefiles/anim/orthros_para.ifp` (in the
patch, binary: `tools/re3/anims/para.py`) and its notice (`notices/Parachute-SanAndreas.md`), and `MODELINFOSIZE` at
**8000 once for all** (`config.h`; `mods.py`'s `MODEL_LIMIT` the same: the parachute at 7200, the boats at 7300 and the
next sessions' models after them — houses and interiors at 7500, the jetpack at 7600 — without raising it again; nothing
else depends on it but tables sized by it — the model infos' pointers, the streaming's infos (it, then the texture
dictionaries, collisions and animation blocks: about 10,200 ids, `CStreamingInfo::m_nextID` an int16), a few of Orthros'
per-model tables —: a model's number is an int16 in the saves — `CEntity::m_modelIndex` — and a uint16 in the shared
world's states, both far over 8000, the page's code knows no limit). A mods' folder with numbers past an older release's
table must never go with it: the game's IDE loader does not check a number against it. The mods' folder:
`data/installers/vice-city-mods/build/2026-12-01-r39-parachute/` (main's recipe with the boats' and the parachute's
fragments, built against `-plus-r39`). The objects' models are read at the start from their model file (`MODELFILE`) and
were gone once a game started: `CStreaming::RemoveAllUnusedModels` (`CStreaming::ReInit`) removed every loaded model
past the game's own with no reference, whatever its flags (Vice Extended's tuning parts spared by their numbers' ranges
only), and such a model is in no CD image — the patch spares any model in no CD image (`Streaming.cpp`). Checked on a
dev build of `-plus-r39` + the patch with that folder: `mmo-check --scenario freepara` 17/17 in 217 s (the objects'
models there after the game's start), `freesaves` 17/17 in 213 s. Before (`-plus-r38` + the patch, the objects' models
read again from their file on first use, `build/2026-12-01-r37-parachute/`):
`freepara` 17/17 in 222 s (960 × 540: out of a helicopter 90 m over the sea, opened by hand at 75 m, steered, braked,
landed in the sea and swimming; off the Hyman Condo's tower, 56 m, opened by itself at 34.9 m, landed at 6.1 m/s;
unhurt), `--scenario parachute --admins` 9/9 in 725 s (640 × 360: B sees A fall with the pack, under the canopy, A
lands by B), `freesaves` 17/17 in 193 s; `data/proof/vice-city-parachute-2026-12-01/`.

`revc-orthros-story-save-anywhere.patch` (2026-12-01, the owner's "oui") applies after `-plus-r33`'s thirty-five
patches (checked on a fresh copy of the pinned sources): the story saved anywhere — the free mode's pause menu row
"Save Game" (`OrthrosExtras::SetPauseSaveEntry`, its save screen through `m_bActivateSaveMenu`, `C_PcSave::SaveSlot`
with `SaveMenuOpening`: the story's own files, `GTAVCsf<n>.b`) in a story game too, never in a shared world (no row).
A save made away from a safe house is the game as it is: the game comes back to that place — its player standing
where he was saved, as the free mode's and a mission's retry do (the saved player's position; the script's threads
where they were) —, the time as it was (`DoGameSpecificStuffBeforeSave` lets a safe house's six hours pass: not
there), nothing else changed in the save — the same format: every earlier save, the game completed at 100 % included,
loads as before, and these load in an older release. So it is refused, the row greyed with its reason beside it, where
the place would not come back right: on a mission or a side mission (its script would be saved half way: refused,
not abandoned — a mission's end clears its entities, a save half way would load them gone), during a rampage, with
stars (the police's hunt is not saved), in a vehicle (the game saves its player only on foot — `CPools::SavePedPool`
leaves a ped in a vehicle out: no player in the save —, and not that vehicle), inside a building (an interior's doors, music and people are its script's), during a fade or
a cutscene, the player not on his feet and his own. Vice Extended's (its `AUTOSAVE_AND_SAVE_ANYWHERE`, from its pause
menu): refused on a mission, with stars, moving, in the air, during a fade; in a vehicle allowed — the vehicle and the
player's seat saved, its save format changed (a flag of its own: its saves and the game's apart). The story's
autosave after a mission (`revc-orthros-vext-rest2.patch`), the free mode's saves and the shared world are as they
were. The checks' state: `pauseSave` ({ row, free, refusal, anywhere, pos, clock, interior }); the test command
`swimtp` takes a player out of an interior first, as the free mode's teleport does (`Social_LeaveInterior`). Checked on
a dev build (scratch server, SwiftShader at a frame a second or less, 640 × 360): `mmo-check --scenario
storysaveanywhere` 9/9 in 241 s (the game completed at 100 % loaded as a story game: "Save Game" refused on a mission,
its reason shown; in Ocean Drive, saved over its first slot; the page reloaded, "Load Game": the player 0 m from where
he was saved, the clock as it was), `storyautosave` 6/6, `freesaves` 16/16;
`data/proof/vice-city-story-save-anywhere-2026-12-01/`.

`revc-orthros-water-loadmenu.patch` (2026-12-01, the owner's two wishes) applies after `-plus-r34`'s thirty-six patches
(checked on a fresh copy of the pinned sources). **The water far off**: the owner saw, by day near Starfish Island, a
pink and white sheet where the water should be beyond the quay's; here, from the bay, black and olive slabs. re3 draws
the PS2's water (`config.h` leaves `PC_WATER` out): its far polygons, 64 to 256 m a side, repeat the water's texture
2 to 8 times (UVs up to 8) and bind its raster through the render state (`CWaterLevel::RenderWater`,
`RenderTransparentWater`) without its addressing; librw binds a raster with the state's addressing — whatever the last
texture drawn left (`gl3device.cpp`'s `setRasterStage`) —, so after a texture made to clamp the water's edge pixels
were stretched over the far water, its colour the last texture's and the view's. Fixed in the engine, not the data: the
water's addressing set to wrap before its raster is bound (`WaterLevel.cpp`, under `ORTHROS_EXTRAS`); the test command
`waterwrap 0` leaves it as before, for a photograph of both at the same place (`--scenario freewater`,
`MMO_WATER_AB=1`). The mods' files are not its cause: `particle.txd` and its water textures (`waterclear256`,
`waterreflection2`, `sandywater`, `waterwake`) are the same before the first Vice Extended lot
(`build/2026-11-30-r30-equipped/`) and since, every one wrapped; `mods.py check` reads the files, the state of a frame
is not theirs — nothing for it to find. **Load in either mode**: the main menu's and the pause menu's load and delete
pages for both modes (the free mode's page gone, "The free mode" below); the slots' rows drawn by their own slot, not
their rank (`CMenuManager::PrintMenu`: the selector above them). The mods' folder is unchanged
(`build/2026-11-30-r32-vext-rest3/`). Checked on dev builds (scratch server, SwiftShader at 0-3 frames a second):
`mmo-check --scenario freewater` with `MMO_WATER_AB=1` (1280 × 720: off Ocean Beach and in the bay, before — pink and
white or black sheets far off — and after: water), `--scenario loadmodes` 5/5 in 44 s, `freesaves` 17/17 and
`storysaveanywhere` 9/9 on the new menu; `data/proof/vice-city-water-loadmenu-2026-12-01/`. (Its explanation of the
far water was wrong — the sheets came back on the owner's GPU with that release: `librw-im3d-vao.patch` below. The
wrap is kept: the PS2's water wants its texture repeated.)

`librw-im3d-vao.patch` (vendor/librw, 2026-12-01; the owner's second photograph, with `-plus-r37`: the whole bay pink
and violet from a roof, boats on it) applies after `-plus-r41`'s forty-two patches (checked on a fresh copy of the
pinned sources). **The far water's cause**: since the fork's vertex array objects (vendor/librw `9585e79`, 2026-10-19:
Emscripten builds define `RW_GL_USE_VAOS`), librw's 3D immediate draws bound the 2D ones' VAO (`im3DTransform`:
`im2DVao` — upstream's slip, dormant there with VAOs off). Every `RwIm3D` draw read the last 2D draw's vertices
(`im2DVbo`, laid out as 2D vertices: a screen position taken for a world one, the colour and UVs of a HUD's or the
sky's sprite), its indices running past that buffer's end. WebGL 2 in Chrome does not refuse such a draw: the GPU
answers the fetches past a buffer's end as it likes (robust buffer access: zero, or any value in the buffer), and no
WebGL error tells it. So the far water — the flat polygons of `CWaterLevel::RenderWater` and `RenderTransparentWater`,
the whole bay seen from a height — was never drawn where it is: a few triangles near the world's origin instead, the
water's raster stretched over them, the colour of whatever sprite was drawn last; SwiftShader here shows black or olive
bands, the owner's Intel Iris Xe (ANGLE, Direct3D 11) pink and violet sheets. The water near the camera, a mesh with
its own VAO (`ms_pWavyAtomic`), was right — the quay's water fine, the sheet beyond. The other 3D immediate draws were
as wrong: shadows (`CShadows`' render buffer), wakes, skid marks, glass, rubbish, bullet traces, coronas' reflections,
the rain's. Fixed: the 3D draws bind their own VAO (`im3DTransform`, and again in the two render calls, whatever was
drawn between). And a slip of librw's texture state cache in the same family: `setAddressU`/`setAddressV` changed a
bound raster's addressing only when it already had it (`==` for `!=`), so a material's texture made to clamp kept its
raster's repeat while the cache said clamp, and the next raster bound through the render state (the immediate draws')
took the clamp instead — what `revc-orthros-water-loadmenu.patch`'s wrap made up for. The mods' files are not the
cause: the far water's textures are the engine's own (`waterclear256`, 8888, one level; the HD Effects `waterwake`,
DXT5 with its nine levels, is the boats' wakes'). The check: `tools/check/webgl-ranges.mjs` counts the draws that fetch
vertices past their buffers (each program and VAO named: "im3d with the VAO of im2d"), in `mmo-check --scenario
freewater` (its last check), which also photographs the bay from above (`MMO_WATER_VIEWS`: the camera fixed over it).
Checked on a dev build (scratch server, the live version's files, 1280 × 720) against the live `-plus-r41`, the same
places and cameras, on two software GPUs — SwiftShader and Mesa's lavapipe (`MMO_GL=vulkan`, tools/bench/port-perf.mjs's
`vulkan` mode: a draw past its buffers is drawn with zeros by the first, dropped by the second): before, 1,024 draws of
450,430 (SwiftShader) and 2,302 of 777,604 (lavapipe) fetched past their buffers, every one "im3d with the VAO of
im2d", no WebGL error; the bay from above black, or a flat pink and violet sheet hiding the city (SwiftShader, another
run), a flat green one (lavapipe). After: none of 637,711 and 732,267, the water textured to the horizon on both;
`freewater` 6/6, `freesaves` 17/17; `data/proof/vice-city-water-gpu-2026-12-01/`.

`revc-orthros-native-map-pictures.patch` (2026-12-01, the owner: "il manque une miniature dans le menu arsenal pour
batte cloutée, peut-être pour d'autres aussi, à vérifier") applies after `revc-orthros-water-loadmenu.patch` (checked
on a fresh tree: `-plus-r34`'s thirty-six patches, that one, this one), and after the thirty-six alone (its tests'
tree): the cards module's survey of every picture (API version 8,
`cardssurvey on`: the "Pictures' survey" in the cards module's bullet below), and the GARAGE's frames of a vehicle's
parts kept in room for every id (`Shown::nodes`: 32 until then; since `revc-orthros-vext-rest2.patch`, `-plus-r32`,
Vice Extended's lights take a car's ids to 56 — a vehicle with those parts pictured wrote over the next model of the
GARAGE's pool, and the game stopped at the GARAGE's closing, "memory access out of bounds" in `FreeShown`: the live
`-plus-r34` stopped so once its last cards, the planes, had been pictured). The spiked bat's own fault was its data:
`weapons.py` (the mods' folder) and `mods.py`'s `item_problems` ("The cards' pictures" in the mods' section). The map
is the mods' folder's too, no engine change ("The map" there). The mods' folder: `build/2026-12-01-r34-native-map/`
(main's recipe; installed over a version folder that had the older ones, its `models/fronten2.txd` and
`models/orthros/radar.img`/`.dir` deleted). Checked on dev builds (scratch server, SwiftShader, 1280 × 720) with that
folder: `mmo-check --scenario freepictures` 10/10 in 145 s (the ARSENAL's 81 pictures, the dressing's 173, the
GARAGE's 250, a Sabre's tuning's 62 read back: none given up on, none a speck; the GARAGE closed, the game going on),
`freemap` 8/8 in 94 s, `freesaves` 16/16; the GARAGE scrolled to its end and closed: the live `-plus-r34` stopped, the
patched one went on (on `-plus-r34`'s menus: the free mode's page then); `data/proof/vice-city-native-map-2026-12-01/`.

`revc-orthros-cards-collections.patch` (2026-11-30) applies after `-plus-r29`'s thirty-one patches (`-plus-r30`; written after `-plus-r28`'s, checked on a fresh copy
of the pinned sources, built; first written over `-plus-r26`'s, rebased on the new weapons' and the tuning's): the
owner's wishes of 2026-11-30 for every grid — favourites, extensions, kinds by
type, notes true of the vehicle, no underline under the tab shown ("Favourites and extensions" in the cards module's
bullet below; the GARAGE's kinds and notes) —, all under `ORTHROS_EXTRAS`: `orthros_cards.h/.cpp` (API version 6: a
card's place selected — an item may be shown twice —, the stars and their file, the badges, the "Extension" filter and
its list, the module's headings), `orthros_mods.h/.cpp` (`data/orthros/extensions.dat`, `vehicles.dat`'s eighth field),
`orthros_garage.cpp` (17 kinds by type, a vehicle's family by its type — never its kind —, the published audit, the
list view's star), `orthros_dressing.cpp` and `mmo/mmo_skins.cpp` (a skin's extension, `skins.dat`'s `extension` lines),
`orthros_arsenal.cpp` and `orthros_weapons.h/.cpp` (a weapon's extension, `weapons.dat`'s `ext=`; its "carried" note at
its picture's bottom left), `orthros_extras.cpp` (a list's footer narrowed to one line). Nothing read at the start;
`extensions.dat` and the favourites' file read at a grid's first opening. With the mods' folder of this recipe
(`tools/re3/mods.py`: the kinds and extensions of `vice-city-orthros.json`'s fragments; an older folder's pack kinds still
read, as tabs of their own): `data/installers/vice-city-mods/build/2026-11-30-r28-collections/` (the r27-tuning folder's
files but `extensions.dat`, `vehicles.dat`, `skins.dat` and `weapons.dat`). Checked on dev builds of it (scratch server,
SwiftShader at 1-8 frames a second, 1280 × 720, French): `mmo-check --scenario freecollections` 22/22 in 338 s (the
garage's audit empty; helicopters and planes apart, the Air Ambulance without four-wheel drive, its VCS badge; a star
clicked — the card kept in place, not chosen — and taken off from its favourites' copy; Space on three cards, the
favourites first under "Tous"; the filter "Natif", then "VCS", X the next one; the dressing's filter and the fan-made
outfits, a star; the arsenal's filter "SA", a star on the M4; the favourites' file in IndexedDB, the page reloaded: every
star back), and the grids' scenarios as before — `freevehicles` 12/12, `freearsenal` 9/9, `freesearch` 11/11 (their
checks brought to plus-r27's and plus-r28's: the arsenal's 85 weapons — the game's 33 among them, its search on "Natif"
—, V's third view, the tuning; stars a run left taken off first); `data/proof/vice-city-cards-collections-2026-11-30/`.
`mods.py check --game` (and every build) audits the added vehicles' kinds, notes and extensions (146: right). Seen once
in five runs: the page stopped on "memory access out of bounds" in `malloc` while the streaming read a large model
(`CStreaming::FinishLoadingLargeFile`, the grid's pictures being made after three stars), not seen again.

`revc-orthros-cards-equipped.patch` (2026-11-30) applies after `-plus-r30`'s thirty-two patches (`-plus-r29`'s and
`revc-orthros-cards-collections.patch`; checked on a fresh copy of the pinned sources, built): the owner's wishes of
2026-11-30, all under `ORTHROS_EXTRAS` — the grids' equipped items green, the selection's own look, the blue notes
shared by the GARAGE and ARSENAL (`orthros_cards.h/.cpp`, API version 7: "Equipped items green" in the cards module's
bullet below; `orthros_garage.cpp`, `orthros_arsenal.cpp`, `orthros_dressing.cpp`), the planes made ahead of the
player as any vehicle where their whole shape is clear, the runway and its teleport gone (`orthros_garage.cpp`'s
`ClearPlaceAhead`; `orthros_aircraft.cpp`'s `PlacePlane`, `MakeOnRunway`, `OutOfVehicle`, `aircraftplace` and its
state, `mmo_social.cpp`'s `Social_TeleportThen`/`Social_Teleporting` removed; test commands `aircraftat`, `garageboard`
for the checks' flights), the dildos and vibrators hidden from ARSENAL by their data (`orthros_weapons.h`'s
`WeaponHidden`: `weapons.dat`'s `hidden=1` — their types kept: a save or a shared world holding one still loads, the
weapon in the inventory as before; Vice City's own weapons have none: VC has no dildo — San Andreas' four, Orthros'
weapons 48+, are the ones hidden). With the mods' folder `data/installers/vice-city-mods/build/2026-11-30-r30-equipped/`
(`2026-11-30-r30`'s files but `weapons.dat`: the four hidden). Checked on dev builds of it (scratch server, SwiftShader,
1280 × 720, French): `mmo-check --scenario freeequipped` 10/10 in 107 s (a Shamal ahead of the player on Ocean Drive, two
places tried; ARSENAL's 81 weapons, "gode" and "vibro" finding nothing; the .45 and the M4 given, both green; the skin
worn, the Sabre the player is in, its spoiler fitted, green), `freevehicles` 12/12 then `freecollections` 18/18 in one
run, `freearsenal` 9/9, `freesearch` 11/11, `freesaves` 17/17, `--scenario collections` 8/8 (the favourites in the
shared world: B's star kept after B's page reloaded and B back in the world); `data/proof/vice-city-cards-equipped-2026-11-30/`.
Seen once, in a long chained run: the page stopped publishing its state right after `garagespawn shamal`, before the
model was read, nothing in its logs; `freeequipped` alone passed twice. The flights' scenarios (`freeplanes`,
`planes`) are brought to the plane put ahead (`aircraftat`, `garageboard`), not run.

`revc-orthros-key-positions.patch` (2026-11-30) applies after `-plus-r23`'s twenty-five patches (`-plus-r24`):
the game's controls read by the keys' places, the text by their characters, the keys named as the player's keyboard has
them, the saved keys moved once ("The game's controls by the keys' places" below; with the page's
`src/web/keyboard-layout.js`). Checked on a dev build of it over plus-r22's (scratch server, SwiftShader under a frame
a second while playing): `mmo-check --scenario freelayout --width 1280 --height 720 --lang fr --discard` 12/12 (196 s;
an AZERTY page, the on-foot controls' page photographed) and `--scenario freekeys,freesearch` 23/23 (91 s; a US
keyboard), as over plus-r19's before; `data/proof/vice-city-key-positions-2026-11-30/`. The planes' keys
(`revc-orthros-special-vehicles.patch`) are the bound keys' state: read by their places as well.

`revc-orthros-vext-move-fixes.patch` (2026-11-30) applies after `-plus-r24`'s twenty-six patches (checked on a fresh
copy of the pinned sources), under `ORTHROS_EXTRAS`, in the movements' module (`src/extras/orthros_move.cpp`): **the
crouch or the jump key pressed during a roll stands the player up at its end** (`EndRoll`; the state's
`move.rollKeys`, and the player's jumps launched and their frames looking for a climb in the air: `move.jumps`,
`move.airFrames`). The player's controls are not read in `PED_ROLL` (Vice Extended's as well), and with the aim and a
side key held on, Vice Extended's rolls follow one another (plus-r19 too: `freemove`'s 1.5 s hold makes two): the key
pressed in the second roll was lost — `freemove`'s "the crouch key again", whose check after the roll had seen the
second roll's first frame (its animation still at nought: not named), then Space, the player still crouched, stood him
up instead of jumping at the low ledge (Orthros' and Vice Extended's rule). A key-by-key trace of a run on plus-r24
showed it: C injected in `PED_ROLL` and read by no one, Space read by `PlayerControlZelda` with `bIsDucking` set. The
test's own misses, under a frame a second: the fence's Space while the high wall's pull-up still went on (read by no one
in `PED_CLIMBING`; twice), the low and the high ledge's climbs' start waited 20 s (they climbed), once a fence's plain
jump (no vault found in the air). `freemove` now waits up to 60 s for a climb's start, 90 s for the stand-up, 180 s for
the high wall's pull-up, and for a climb's end before the next one. Checked on dev builds of the patch (scratch server,
SwiftShader at 0-5 frames a second): `freemove` 15/15 in 363 s (the roll's check in the second roll again: C kept,
`rollKeys` 1, he stood up at its end) and 15/15 in 400 s, `freevext` 9/9 in 104 s; the trace, the runs on plus-r24 and
plus-r19: `data/proof/vice-city-vext-move-fixes-2026-11-30/`.

`revc-orthros-keys.patch` (2026-11-30) applies after `-plus-r12`'s thirteen patches (not yet in a release): Orthros'
windows on keys of their own instead of codes — 0 the help, 1 the garage, 2 the dressing, 3 the arsenal, 9 the
teleport, Tab the inventory, read by their place on the keyboard ("Orthros' keys" below) —, the codes `HELP`,
`GARAGE`, `DRESSING`, `ARSENAL` and `TELEPORT` and the chat's words gone, the game's Action moved from Tab to E, and the
inventory's map (`Map::DrawWhole`). Nothing read at the start. Checked with `mmo-check --scenario freekeys` (one page,
the free mode: an AZERTY's 1 sent as the page's event, `code` Digit1 and `key` "&") and the scenarios it changed.

`revc-orthros-cards-still.patch` (2026-11-30, the owner's wish — "aucun changement entre un élément que la souris
survole ou pas") applies after `-plus-r13`'s fourteen patches (rebased on them the same day): still cards in every grid (the cards' API version 3: no
live model, nothing selected under the mouse, the keys' selection framed), each vehicle's colours kept (its picture
made again by C) and what is special about it under its card — its list view's preview still turning, the owner's
precision: "dans la vue liste du garage on peut laisser les voitures tourner, c'est intéressant, mais pas dans la
grille" —, the weapon carried of each kind in ARSENAL's headings and tabs, and the brass knuckles in ARSENAL's melee
tab (the bullets below). All under `ORTHROS_EXTRAS`; nothing read at the start.

`revc-orthros-speedometer.patch` (2026-11-30) applies after `-plus-r14`'s fifteen patches (checked on a fresh copy of
the pinned sources): the speedometer (the bullet below), all under `ORTHROS_EXTRAS` — its module
`src/extras/orthros_speedometer.h/.cpp`, also the one place of the vehicles' speeds as Orthros shows them (`SpeedKmh`,
`SpeedInUnit`, `SpeedUnit`, `SpeedText`: the game's units to km/h, km/h in French and mph otherwise), which the garage
uses now instead of its own (its figures unchanged); one call in `CHud::Draw` (after the vehicle's name), its entry in
the Display page (`MenuScreensCustom.cpp`), its name among the `ORT_*` texts and its key in the checks' state
(`mmo_wire.cpp`). Not yet in a release.

`revc-orthros-godmode.patch` (2026-11-30) applies after `-plus-r15`'s sixteen patches: the GODMODE code ("Orthros'
modified Vice City" below), all under `ORTHROS_EXTRAS` — `src/extras/orthros_godmode.cpp`, its line in the help's list, its
code in `CPad::AddToPCCheatString`, its reset at each game's start (`StartingGame`), its test command and state key
(`mmo_wire.cpp`), and a one-line question to it (`OrthrosExtras::Invincible`) in the game's damage paths:
`CPed::InflictDamage` (`PedFight.cpp`), `CPed::SetDie` and `SetDead` (`Ped.cpp`), `CVehicle::InflictDamage`,
`CAutomobile::VehicleDamage` / `BlowUpCar` / `BurstTyre`, the same three of `CBike`, `CBoat`'s collision damage and
`BlowUpCar`, `CFireManager::StartFire` on an entity (`Fire.cpp`). Nothing read at the start.
`revc-orthros-render-distance.patch` (2026-11-30) applies after it: the draw distance to 3 (below, "How far the city
is drawn"), under `ORTHROS_EXTRAS` — the menu's slider and an ini file's value (`Frontend.cpp`, `DRAW_DISTANCE_MAX`),
`src/extras/orthros_render.cpp` (the test commands `render` and `view`, the state key `render`). Nothing read at the
start.

`revc-orthros-cards-search.patch` (2026-11-30) applies after `-plus-r16`'s eighteen patches (checked on a fresh copy of
the pinned sources): the grids' search field (the cards module's bullet below, API version 4), all under
`ORTHROS_EXTRAS` — `orthros_cards.h/.cpp` (the field, its words and their folding, the filter, its keys and text), the
three hooks in `orthros_extras.h/.cpp` (`ListSearchKey` before a list's own keys, `ListTyping` in `WindowKeyDown`,
`ListFooter` for the footer), the typed text handed on by `sdl2.cpp` (`ListTextInput`, beside the shared world's), and
each grid's `words` (`orthros_garage.cpp`, `orthros_dressing.cpp`, `orthros_arsenal.cpp`). In `-plus-r17`.

`revc-orthros-cards-hover.patch` (2026-11-30) applies after `-plus-r17`'s nineteen patches (rebased on the search's at the merge: the search's own
`keyed` gone with the others): the owner's precision on the still cards — "quand j'ai dit retirer les
animations de la grille, je voulais dire le truc qui fait tourner les objets. Mais le fait que ça mette en couleur ce
qu'on survole, faut garder ça, avec le C pour changer de couleur et tout, sinon on comprend pas bien ce qu'on
survole" —: in every grid the card under the mouse selected and lit again, the cards still (the cards' API version 5,
below). `orthros_cards.h/.cpp` and the three grids' card drawing and `Cards::Draw` call; all under `ORTHROS_EXTRAS`,
nothing read at the start. Checked on its build with `mmo-check`: `--scenario vehicles,dressing,scroll,arsenal` (every
hover check passed — the card selected and framed, its picture's pixels still, no picture made nor model asked, C on the
hovered vehicle —; B's page crashed once in WebAssembly when joining again at the arsenal's end, not seen again in the
two runs after), `--scenario scroll,arsenal` (25/25, 223 s: the wheel's glide selecting under the still mouse, a cut
card hovered, the join again), `--scenario freevehicles,freearsenal --width 1280 --height 720` (22/22, 165 s;
photographs in `data/proof/vice-city-cards-hover-2026-11-30/`).

`revc-orthros-vext-move.patch` (2026-11-30) applies after `-plus-r18`'s twenty patches (checked on a fresh copy of the
pinned sources; written over `-plus-r16`'s, rebased): the movements on foot of Vice Extended and the swimming ("Movements on foot" and "Swimming" below), all
under `ORTHROS_EXTRAS` — `src/extras/orthros_move.h/.cpp` (the crouch, the climbs, the sprints with a weapon, their
animations' file and the game's groups), `src/extras/orthros_swim.cpp` (the swim, the work of the `swim` branch's
`revc-orthros-swim-wip.patch` taken up: it supersedes it), one grouped member in `CPed` (`m_orthrosMove`, the climb's
state) and two ped states (`PED_CLIMBING`, `PED_ROLL`, where Vice Extended has them: not in control, still shootable —
the states after them are numbered one more or two more than the game's; nothing saves them), `NUMANIMATIONS` 500
(`config.h`), one-line calls in `Ped.cpp`, `PedAI.cpp`, `PlayerPed.cpp`, `Cam.cpp`, `AnimManager.cpp`, the vehicles'
drowning (`Automobile.cpp`, `Bike.cpp`, `Boat.cpp`), `PlayerInfo.cpp` and `main.cpp`, the test commands and state keys
(`mmo_wire.cpp`); the animations' file `gamefiles/anim/orthros_move.ifp` (a binary part of the patch, 313 KB: build.sh
copies the fork's `gamefiles/` into the release) and the credits `notices/ViceExtended-movements.md`, which build.sh now
copies into the release's `notices/` with the sources' licences (any file of the patched tree's `notices/`). The file
is made again, the same bytes, by `python3 tools/re3/anims/move.py <Vice City's folder> <out .ifp>` (Vice Extended's
`ped.ifp` downloaded from its pinned commit, its digest checked, or `--vext <file>`). Read at a game's start with
`ped.ifp`: no learned order or launch set reset.

`revc-orthros-vext-other.patch` (2026-11-30) applies after `-plus-r19`'s twenty-one patches (checked on a fresh copy of
the pinned sources): Vice Extended's additions other than the movements on foot (below, "Vice Extended"), in Vice
Extended's own code under its own macros, defined in `core/config.h` for `ORTHROS_EXTRAS` only — `FIRING_AND_AIMING`,
`FIRST_PERSON`, `IMPROVED_MENU_AND_INPUT`, `EX_ROCKET_LAUNCHER_THIRD_PERSON_AIM`, `EX_PED_ANIMS_IN_CAR`, `FEATURES_INI`.
Its code was merged from `x87/gta-extended-2025` three ways (its base: re3's `4b747e56`, a few days before the last
commit the history it sits on names), each of its other macros resolved as undefined (`tools/re3/vext/punifdef.py`, the
way to take more of it), its changes outside any macro left out (its mirror mode, its audio, its formatting) — what it
changed of a function outside them is in the macro's `#else`. Around it, `src/extras/orthros_vext.h/.cpp` (features.ini's
values, the animations' file, the menus' texts, the state key `vext`, the test commands `vextfp`, `vextaim` — the vehicle
camera's drive-by aim turned at a player's copy, its one line in `CCam::Process_FollowCar_SA` — and `vextmarker`), Orthros' game file
`gamefiles/anim/orthros_vext.ifp` (43 of Vice Extended's animations — 19 of its `anim/ped.ifp`, the 24 bike drive-by
poses of its `models/ViceEx/anims.img` —: `tools/re3/anims/vext_anims.py`, 180 KB, loaded with `anim/ped.ifp`), its credits `notices/ViceExtended-aiming.md` (build.sh copies the patched tree's `notices/` into
the release's, as the movements' `ViceExtended-movements.md`), `NUMANIMATIONS` 500 for Orthros' edition (the game's 410, these 43 and the movements port's
about 27: 480), `MENUPAGE_CONTROLLER_SETTINGS` named the controls'
page in a build without the gamepad's (Vice Extended's entries name it). Vice Extended's aiming and first person read its
movements on foot (the crouch's roll, the swims, the climbs) through `VEXT_ROLLING`, `VEXT_SWIMMING`,
`VEXT_CLIMBING(_UP)` (`core/common.h`): Orthros' movements port's `OrthrosExtras::Swimming` and `Climbing` (it has no
roll: false), or Vice Extended's own under its macros (`CROUCH`, `SWIMMING`, `CLIMBING`, not defined); its wanted
system's hiding (`IMPROVED_TECH_PART`) through `VEXT_PLAYER_HIDES` (false); four of its blocks need both its movements'
macros and its aiming's (`#if defined CROUCH && defined FIRING_AND_AIMING`…), kept as they are (dead). The movements
port's crouch comes first in `CPlayerPed::SetRealMoveAnim` (its stance, walk and rolls), then the aiming's walk.

`revc-orthros-mods.patch` (2026-11-30) applies after `-plus-r19`'s twenty-one patches (checked on a fresh copy of the
pinned sources; first written after plus-r16's, rebased: the grids' search finds the added vehicles by their words, the
tabs up to 24 — the garage's added kinds): Orthros' mods ("Mods of Orthros' Edition" below), all under `ORTHROS_EXTRAS` — `src/extras/orthros_mods.h/.cpp`
(`data/orthros/mods.dat` loaded after `default.dat`, `REPLACE`, `text.dat`, `vehicles.dat`, an added vehicle's sound),
`CGame::Initialise` (`Game.cpp`), `CTxdStore::LoadTxd` (`TxdStore.cpp`), `OrthrosExtras::Text`, `cAudioManager::
ProcessVehicle` (`AudioLogic.cpp`), the handling file's added names (`HandlingMgr.h/.cpp`), the limits (`config.h`,
`CarCtrl.h`, `Cards::MAX_TABS`), the garage's list read from the data (`orthros_garage.cpp`), the skins' list read from
the data and their models from the mods' images (`mmo_skins.cpp`), a vehicle's own wheels (`VehicleModelInfo.cpp`), an
added motorbike's riding (`Bike.cpp`). What it reads at the start: `data/orthros/mods.dat`
and the files it names, when the version has them; nothing without.

`revc-orthros-vext-fixes.patch` (2026-11-30) applies after `-plus-r20`'s twenty-two patches, and after `-plus-r22`'s
twenty-four (checked on fresh copies of the pinned sources; built on both), all under `ORTHROS_EXTRAS`:
- **The walk while aiming a heavy gun stood still** (`GunMove_FWD` played, the player on the spot, now and then): the
  animations' velocity extraction (`FrameUpdateCallBackWithVelocityExtraction*`) weighs the whole animations' root motion
  by what the partial ones leave (`1 - their blend`); the game's standing fire poses of the rifles, the submachine guns,
  the Python, the shotgun and the flamethrower (`RIFLE_fire`, `UZI_fire`, `buddy_fire`, `python_fire`, `shotgun_fire`,
  `FLAME_fire`) move the whole body, root included, and play at full blend while a gun is aimed: no weight left for the
  walk's (a walk that started while the pose was still fading in moved, the runs that passed). Vice Extended ships its
  own copies of them, the upper body only (15 bones, no root: its `models/ViceEx/anims.img`); they are in Orthros' file
  now (`anim/orthros_vext.ifp`: 49 animations, `tools/re3/anims/vext_anims.py`) and the groups take them instead of the
  game's (`OrthrosVext::Override`, `CAnimBlendAssocGroup::CreateAssociations`) — every ped's, the copies of the shared
  world alike.
- **The drive-by's aim did not follow the mouse** (its shots hit now and then): Vice Extended turns the game's free
  camera on (`CCamera::bFreeCam`: its default `true`, "restore the defaults" too) and takes its toggle out of the menu;
  the port had taken the toggle out but kept the default off. The vehicle camera stayed the game's
  (`Process_Cam_On_A_String`), not the one Vice Extended's aiming from a seat turns with the mouse
  (`Process_FollowCar_SA`): the crosshair stayed ahead of the car (on its roof at times), and a shot hit only a B in front
  of it — when the car, its handbrake let go while aiming (Vice Extended's) on the sloping street, had not rolled onto
  him (the earlier runs that passed; `vextaim` turned nothing). Now on, as in Vice Extended, on foot as well: the player
  walks where the camera looks (`PlayerControlZelda`, the free camera's) instead of turning with the mouse
  (`PlayerControl1stPersonRunAround`) — Vice Extended's controls. The state's `vext.freeCam`. The check drives on the
  beach's sand (flat and open: by the hotel the car stood askew on a planter's edge, B by the porch's pillars), B 8 m on
  the driver's side, and the test's `look` steers the vehicle camera too (`OrthrosVext::AimTest` in
  `CCam::Process_FollowCar_SA`, once the frame's vectors are worked out: the angles turned by the angle between the
  crosshair's line and the target, `OrthrosMmo::Combat_LookAt`, and the vectors worked out again, a few passes — a
  correction a frame late lagged 3 degrees behind a car that moves —; `LookStep` only measures there): the check fires
  with the real buttons (right held, left clicked), as on foot (`vextaim` kept).
- The state's `vext.walk` (move state, the pad's speed, the animations' move, the walk key).
Nothing read at the start but the animations' file (31 KB more). Checked 2026-11-30 (dev builds on a scratch server,
headless SwiftShader at 0-5 frames a second, load 15-30; `data/proof/vice-city-vext-fixes-2026-11-30/`): with the final
build the drive-by's shot, the real buttons, hit B in 5 runs out of 5 (`mmo-check --scenario vext`,
`MMO_VEXT_STEPS=walk,driveby`, 244-535 s; the last 14/14 in 248 s), the aiming walk moved the player in every run
(`vext`; `freevext` 9/9 in 108 and 119 s), Left Alt's press and release kept from the browser (`freevext`). The other failures there were the
test machine's (0-0.1 frame a second: waits since made longer).

`revc-orthros-more-cars.patch` (2026-11-30) applies after `revc-orthros-key-positions.patch`, `-plus-r24`'s last
(checked on fresh copies of the pinned sources with `-plus-r24`'s twenty-six patches and `-plus-r23`'s twenty-five: the
trees built and tested; first written after `-plus-r21`'s twenty-three, the mods' last): what the vehicles of "More cars" (below) need besides the mods', all
under `ORTHROS_EXTRAS` — the mods' own wheels extended to the wheels under the `wheel_*_dummy` frames (`OrthrosOwnWheel`
in `CVehicleModelInfo::PreprocessHierarchy`: one mechanism; the special vehicles' planes, their wheels under the
dummies, drawn the same — `HideGenericWheels` finds no generic wheel left to hide), the roles and
patrols of added vehicles (`src/extras/orthros_vehicles.h/.cpp`, `VEHICLE_ROLE` in `Vehicle.cpp/.h`, `Automobile.cpp`,
`Population.cpp`, `CarAI.cpp`, `CarCtrl.cpp`, `Streaming.cpp`; `vehicles.dat`'s role and patrol fields read by
`orthros_mods.cpp`), the collisions' pool (`config.h`), 256 added handling names and their accessors' `int32` ids
(`HandlingMgr.h/.cpp`, the garage's call), `CDarkel`'s table guarded (`Darkel.cpp`). Nothing more read at the start.

`revc-orthros-new-weapons.patch` (2026-11-30, the owner: "oui toutes les armes, go") applies after `-plus-r26`'s
twenty-eight patches (the mods', Vice Extended's, the special vehicles' and the more cars' among them; checked on fresh
copies of the pinned sources: applied after `-plus-r26`'s, `-plus-r25`'s twenty-seven and `-plus-r22`'s twenty-four,
built on `-plus-r26`'s and `-plus-r22`'s): Orthros' weapons beyond the game's 37 ("Orthros'
weapons" below), all under `ORTHROS_EXTRAS` — `WeaponType.h` (the types 48-207 after the game's special ones,
`NUM_WEAPONTYPES`, `BaseWeaponType`, `SoundWeaponType`, `IsWeaponType`), `CWeaponInfo`'s table to `NUM_WEAPONTYPES` and
`OrthrosExtras::LoadOrthrosWeapons` after the game's `weapon.dat`, the models made by `LoadOrthrosWeaponModels` before
the streaming starts (`CFileLoader::LoadLevel`), `TXDSTORESIZE` +200 and `WEAPONMODELSIZE` +200 (`config.h`); every
place the game decides by a weapon's type — how it fires (`CWeapon::Fire`, `FireInstantHit`, `FireProjectile`…), its
effects, the camera, the HUD, the peds' and vehicles' damage, the pickups, the scripts' "damaged by any weapon" —
asks its base instead (`BaseWeaponType(t)`: the type itself for the game's, so its game is unchanged), the sounds its
sound's (`AudioLogic.cpp`); the checks of a valid weapon (`< WEAPONTYPE_TOTALWEAPONS`) `IsWeaponType` (the pickups, the
shared world's state, shots and characters); the specials in `orthros_weapons.cpp` with a call in `CWeapon::Fire`
(flare, 40 mm grenades, extinguisher), `FireInstantHit` (nails, black powder), `FireProjectile`, `CProjectileInfo`'s
`AddProjectile` / `Update` / `RemoveProjectile`, `CPlayerPed::ProcessPlayerWeapon` (the grenade launcher's input) and
`CPad::GetLookBehindForPed` (none while it is in hand); the launcher's rounds in `CWeapon`'s padding
(`m_nLauncherRounds`, saved in it: the game's saves have 0 there), refilled by `CPed::GiveWeapon`, shown by the HUD
("40mm: 9"); the arsenal's grid to `NUM_WEAPONTYPES`; the shared world's projectiles of Orthros' weapons
(`OnProjectile`), its remote shots' effects (`MuzzleFlash`), the test command `launcher` and the combat state's
`launcherShots`, `launcherRounds` (`mmo_combat.cpp`), a rocket launcher's `fire` from its own camera, and `fire` at a
target shooting it as a pad's lock with the auto-aim does (`CPad::IsAffectedByController`, the menu's auto-aim,
`bIsAutoAiming` for the shot: with Vice Extended's aiming a player's shot follows the crosshair otherwise, and `fire`
missed whatever it named since plus-r20); `MODELINFOSIZE` 6700 (the weapons' models 6500-6699); the test state of the
planes and the garage (`AircraftDebug`, `GarageDebug`, published every 500 ms under `?mmotest`) reads the vehicle pool
only while a game is played (`gGameState`): between a game's end and the next one's start — the shared world left and
joined again — the pools are deleted (`CPools::ShutDown`) and not made again yet, and that read of the freed pool
crashed the page now and then ("memory access out of bounds", seen with the weapons over `revc-orthros-vext-fixes.patch`;
test pages only). Checked on `-plus-r26` with this patch and the mods' folder built with the weapons (`mods.py build`:
the mods, the special vehicles, the more cars and the weapons; 2026-11-30): `mmo-check --scenario newweapons --admins`
(302 s, 17/17: an AK-47's bullets and a double-barrelled shotgun's pellets hurt the other player, who sees the weapon in
hand; the M16's grenade and an RPG-7's rocket kill a ped — each at its own place: a ped made where a blast had just
killed one died in its fire now and then —; a flare seen; the inventory; kept on the character when A leaves and joins
again), `--scenario basic,combat --admins` (8/8 and 10/10: B leaves and joins again; `combat`'s `fire` kills B) and
`--scenario freenewweapons` (148 s, 15/15: the arsenal's 85, four given, saved, reloaded: kept); earlier on `-plus-r22`
(`newweapons,combat` 27/27, `freenewweapons` 15/15) and on it with `revc-orthros-vext-fixes.patch` (`newweapons,basic,combat`
35/35, `freenewweapons` 15/15); `data/proof/vice-city-new-weapons-2026-11-30/`. Not yet in a release.

`revc-orthros-arsenal.patch` (2026-11-29) applies after `-plus-r8`'s eight patches (the cards' grid shared by the
garage, the dressing and the arsenal, `src/extras/orthros_cards.h`, its API version 1): the ARSENAL code (the bullet
below), all under `ORTHROS_EXTRAS`. It makes `src/extras/orthros_weapons.h/.cpp` the one module of the weapons' names,
kinds, figures, the ammunition the arsenal gives, their own models and the HUD's icons — the arsenal's table and the
inventory's merged —, used by both (the inventory: the game's names and the arsenal's figures, "The inventory" below),
and moves the garage's requests to the streaming (`AskModel`, `AskModelAgain`, `LetModelGo`) into
`orthros_extras.cpp`, the garage's and the arsenal's. Nothing read at the start.

The fork's commits make the desktop build a browser one, nothing about a game (all under `__EMSCRIPTEN__`):

- **One thread, the browser's turn**: the game's main loop is kept as it is; with JSPI its
  WebAssembly stack is suspended once per iteration until the browser's next frame (`OrthrosFrameYield`,
  `src/skel/orthros_web.cpp`), and during long loads every 50 ms at most (`OrthrosLoadingYield`, in `LoadingScreen`) —
  events, painting and fetches go on meanwhile. Streamed audio files are read on the game's thread
  (`MULTITHREADED_AUDIO`, `FLUSHABLE_STREAMING` off).
- **Streaming that never stops the game** (`CdStream_posix.cpp`, `OrthrosFileReady` / `OrthrosFileWait` /
  `OrthrosFileComplete` in `orthros_web.cpp`): with no streaming thread, a model's read is done at once when its bytes
  are here; else the page fetches them in the background and the game goes on — `CdStreamGetStatus` reports the read
  under way and does it once they are here, as the original's thread would have; only `CdStreamSync` (the game
  needing a model now: a loading screen, a cutscene) waits. The CD images and the sound bank are named to the page as
  files read at random (loaded whole in the background). A pedestrian's comment whose bytes are not here is not said
  that time (`LoadPedComment`), rather than waiting for them; a mission's audio still waits.
- **Frames on the browser's frames**: the frame limiter at 60 frames a second (the original's 30 judders on a 60 Hz
  screen: a frame shown twice, then once), meeting its period at the browser's frame — the game's timer counts whole
  milliseconds, and a period met a millisecond late waited a whole browser frame more (20 to 30 frames a second
  instead of a steady 30 before). The menu's "Frame limiter" off: every browser frame.
- **The clock**: `psTimer` uses `emscripten_get_now()` — the browser has no `CLOCK_MONOTONIC_RAW`, whose
  `clock_gettime` failed and left the game's time standing still (a black menu: its fade-in never progressed).
- **The window**: always the windowed video mode, the canvas' box on the page, never an exclusive one (the screen's
  size: `CameraSize` then took the game's screen for the monitor's — the 3D view's aspect ratio and the menus' hit
  areas off by the header's height, a click on "Start game" missing it); SDL's size changes
  (`SDL_WINDOWEVENT_SIZE_CHANGED`) resize it (`resizeCB`), full screen being the page's.
- **No `models/txd.img`** (`USE_TXD_CDIMAGE` off): on OpenGL the game takes the card for one without DXT and converts
  every texture of the CD image into that file at its first new game ("Converting textures to optimal format…"), a
  file the browser would hold in memory, put in the player's profile and make again each session (and ~250 MB more
  read); the textures load from the CD image as the original's, WebGL taking their DXT as it is.
- **Its folders**: `userfiles/` (saves, `gta_vc.set`) is created even where `realpath` leaves its buffer empty for a
  folder not there yet — musl's, the browser's C library (glibc fills it): saves could not be written.
- **The mouse**: the game's switches between relative motion and its menus' cursor are told to the page
  (`Module.orthrosMouse`). The game binds the mouse's buttons only if it sees a mouse at its start
  (`GetMouseSetUp`: a cursor position not 0); SDL in the browser knows no position before the first move, so no
  button was bound — no fire, no punch on the left button — and these bindings were saved in `reVC.ini`. A mouse is
  taken as there, and bindings without any mouse button (an earlier build's) get the mouse's defaults back, the keys
  as they are.
- **Memory**: the streaming budget of a 256 MB machine (the browser tells no free memory; `sysinfo` is absent).
- **Sound**: the browser's OpenAL enumerates no device: its default one is described without being opened (a probe
  would leave an AudioContext running — Emscripten's `alcDestroyContext` does not close its own); no EFX lookup.
- **WebGL 2** (librw's fork): a vertex array object per mesh (`RW_GL_USE_VAOS`: a draw binds it instead of enabling,
  pointing and disabling each attribute; librw deleted them as buffers, fixed), immediate draws (HUD, sprites,
  effects) uploaded with one exact-size `bufferData` (WebGL zero-fills a buffer allocated without data: 10,000
  vertices' worth cleared for each draw before), an OpenGL ES 3.0 context and GLSL ES 3.00 shaders (`#version 300 es`; librw knew
  ES 2.0 and 3.1), S3TC through `WEBGL_compressed_texture_s3tc` (the game's DXT textures stay compressed), compressed
  textures defined by their levels' uploads (WebGL refuses `texImage2D` with a compressed format), no swap interval
  (the browser's frame), `Module.orthrosFrame()` after each frame shown.
- **Reads without holding the page** (`src/skel/orthros_fs.js`, an Emscripten JS library linked in): `fd_read` and
  `fd_pread` are asynchronous imports (JSPI): a read of bytes the page has not got yet returns the page's promise, the
  engine suspended until they are here; else it reads at once, as Emscripten's own. Before, a game read over a thin
  link held the page for seconds in a synchronous request: the page unresponsive, the link shared with the background
  loads (18 KB/s of an 85 KB/s link for a new game's first scene), and the headless browser stopping on an internal
  check during such loads.
- **Callbacks' types**: librw's `Atomic::RenderCB` returns the atomic, as RenderWare's: the game's render callbacks
  (`RpAtomic *(*)(RpAtomic *)`) were called through a `void` type — harmless on x86, a trap in WebAssembly ("function
  signature mismatch", the first frame of a new game).

Measured (headless Chromium, SwiftShader, 1280 × 720; `tools/re3/perf.mjs`): the menu at 60 frames a second; in the
city the engine's own WebAssembly takes 1.4 ms a frame (CPU profile: the rest is SwiftShader's rendering — a GPU
decides the frame rate), WebGL calls 4.2 a draw (1,865 for 446 draws a frame) instead of 7.2 (3,397 for 471) before the
VAOs and single uploads, 18 % more frames a second under SwiftShader. Link-time optimisation and WebAssembly SIMD were
not kept: at 1.4 ms of engine work a frame, too little to win.
2026-10-21 (`perf.mjs --drive --warm 10 --seconds 30 --profile`, `revc-web-e312f97-r1`, load 20-30, one run each — the
player on foot in a street with police about): with `--gl discard`, 35 browser frames a second, the engine's work a
frame p50 8.7 ms, p99 38, max 64; no frame gap over 100 ms; its WebAssembly 1.2 ms a frame (4 % of the time); no
synchronous WebGL call a frame; the four longest busy stretches (139-238 ms) 92-95 % native time (the GPU process,
SwiftShader's vertex work), none in the engine's code; the game waited 68 ms in all for its files. With `--gl
swiftshader` (drawn): 3.5 frames a second, stretches of 0.3-5.7 s — SwiftShader's drawing. Nothing in the engine to
fix for its hitches here; a real GPU decides them.
Driving (2026-10-22, `perf.mjs --gl discard --car GETTHEREFAST --warm 5 --seconds 40 --profile`: the game's own vehicle
cheat typed, the player put in the Sabre Turbo, W held, turning now and then — 552-566 draws a frame against ~210 on
foot; `revc-web-e312f97-r1`, scratch server, load 25-40, four runs of 25-40 s): 21.8-23.7 browser frames a second, the engine's
work a frame p50 10.5-14.5 ms, p99 60-127, max 97-243; gaps p99 100-167 ms, max 183-383, 0-4 over 250 ms; the game
stood still for its files (the first run) 9 times in 40 s, 48 ms in all (`models/gta3.img` 42 ms, `Audio/bclosed.mp3` 6 ms; longest
100 ms — the reads the game insists on, `CdStreamSync`'s callers), 57 reads that did not
hold it (1 s, 15.6 MB). Where the time goes, three ways: the CPU profile's longest stretches are 90-95 % "(program)";
a Chrome trace (`--trace-categories toplevel,v8,blink,gpu`) shows the longest main-thread tasks (100-173 ms) with
almost no JavaScript in them (3-7 ms) and the GPU process busy 5-98 ms meanwhile; Linux `perf` on the page's
renderer process (`--js-flags --perf-basic-prof`, `perf record -p`) puts 76 % of its samples in its **compositor
thread** (Chrome's code and the kernel's socket calls to the GPU process: the WebGL canvas composited by SwiftShader
every frame), 18 % in its main thread, and the engine's WebAssembly at 3.4 %. The hitches are the browser's software
compositing and rendering here, not the engine's work nor its streaming: nothing to fix in the engine for them; a
real GPU decides them (the measure to make on a player's machine: `--gl gpu`).
Corrected 2026-10-23: that compositor thread was busy with the headless shell's synthetic mouse moves under the
game's pointer lock (~40,000 a second, "Measuring a port"), not with compositing; the frames' time outside the engine
is the GPU process (the colour filter's screen copies, the 4x multisampled buffer — fixed in r2 — and SwiftShader's
vertex work), measured there with Chromium itself.
First start of a new browser, the learned list made by sessions with the shared first-launch profile (below): 19 MB
on the wire before the menu (the sound bank `Audio/sfx.raw`, the menu's textures and fonts, the engine), about 20 MB
more for a new game's first scene (`models/gta3.img`). With Chrome's network emulation, 50 ms round trip: 85 KB/s, the
menu after 234 s and the first scene 235 s after "New game" (the link used at ~82 KB/s); 1 MB/s, the menu after 26 s
and the first scene 25 s after "New game". The rest of the learned list then loads in the background, and the
browser keeps everything: later starts read its copy.
Playing in a part of the city the browser has not got yet (2026-10-20: `perf.mjs --drive --warm 25 --seconds 45
--net 1024`, a new browser, 1 MB/s, the intro's last loading screen out of the measure; the same server and machine):
with the streaming that waited (`revc-web-ecc4c10-r1`), 11 gaps over 250 ms between frames shown in 45 s, the
longest 5.6 s, the engine's longest frame 2.2 s; with the streaming that goes on (`revc-web-6f038e2-r1`), the game
waited for no file (0 ms), 2 gaps over 250 ms (317 ms the longest — SwiftShader's rendering in the GPU process, no
JavaScript or WebAssembly running), the longest frame 245 ms, 50 MB loaded in the background meanwhile. In the
measure that kept the loading screen, the game waited 0.2 to 0.4 s in all, for that screen's own files.

The shared first-launch profile (`profileSeed` in the manifest, `src/shared/profile-seed.js`) matters here: the game's
first start reads the header of each of its ~1,200 audio files to build `Audio/sound.cache` (a few KiB each, a 64 KiB
piece each on the wire: ~80 MB). Once two sessions reported the same cache, a new player's empty profile gets it and
the game reads none of them.

### Orthros' modified Vice City

`vice-city-orthros` ("Grand Theft Auto: Vice City — Orthros Edition", `1.1 · Orthros`, over the Windows card's files
as reVC's; `"modified": true`: the "Modified" tag on its card and among the library's filters)
runs the release `revc-web-e312f97-plus-r48` (since 2026-11-30; first `-plus-r1`): the same fork commit as reVC's, built with
`-DREVC_ORTHROS_EXTRAS=ON` (lock.json: a build's own `cmake`). That option compiles `src/extras/orthros_extras.cpp` in
and its hooks (all under `ORTHROS_EXTRAS`: the reVC card's build has none of them). Everything is in the game itself:
the page starts it as any re3 version (no `modes`).

- **Orthros' keys** (`revc-orthros-keys.patch`, 2026-11-30, the owner: "au lieu de cheat codes… sur les touches 1, 2
  et 3 directement", "comme les jeux qui lancent des sorts avec ces touches"): **0** the help, **1** the garage, **2**
  the dressing, **3** the arsenal, **9** the teleport, **Tab** the inventory, while playing (the story, the free mode,
  the shared world: everyone's there, none pausing it). A key opens its window and closes it again; another of them
  closes the window open and opens its own. They are read by their place on the keyboard, whatever its layout — the
  row of digits above the letters, where an AZERTY's 1 types "&": the browser's `KeyboardEvent.code` (Digit1…), SDL's
  scancode, taken in `sdl2.cpp` before the game's keymap (which reads the character: `SDLK_1` never comes from an
  AZERTY) by `OrthrosExtras::WindowKeyDown`; a key taken is neither the game's nor the cheats' reader's, its release
  neither. They are the game's (or the text's) in its menus — the shared world's lobby and its text fields are menu
  pages —, while the chat's line is typed (a 1 is typed there) and out of a game. The numeric keypad is not used: the
  game's default controls hold it (fire on 0, looking around and the turrets on 1-9, the weapons on . and Enter).
  None of these keys is the game's but Tab, its "Action" on foot (`PED_ANSWER_PHONE`: buying a property, the
  pickups to take with a key; its texts say `~k~~PED_ANSWER_PHONE~`): the action moved to **E** (no key of the game's
  on foot — the look right in a vehicle — at the same place on a French keyboard), in the defaults and in a player's
  saved controls (`OrthrosExtras::ControlsLoaded`, after the settings are read; saved so), its texts then naming E.
  Tab is the open window's where it has a use (the grids' kinds — the garage, the dressing, the arsenal —, the
  teleport map's places), the inventory's otherwise; on the page its default is prevented (SDL's, for Tab: the page's
  focus never moves). The codes `HELP`, `GARAGE`, `DRESSING`, `ARSENAL` and `TELEPORT` are gone, and the chat's words
  "garage", "teleport"… are lines like any other; the game's own codes keep their rules (only administrators cheat in
  a shared world, docs/mmo.md). Test state `window` (the window open) and `actionKeys`; checked by `mmo-check --scenario
  freekeys` (an AZERTY's 1 sent as the page's event, `code` Digit1 and `key` "&"; the others pressed by Playwright).
  2026-11-30, the patch built over `-plus-r12`'s: `freekeys` 7/7 at 1280 × 720 (French; ~30 s its own after the free
  mode's start and fade, its two photographs included), and before its focus and pause menu checks, at 1920 × 1080
  and 1024 × 768 (English); `chat,vehicles,dressing,scroll,inventory,arsenal
  --admins` 41/41 (331 s); `freemode` 6/6, `freeteleport` 12/12, `freevehicles,freearsenal` 16/16, `freeinventory`
  3/3, `freedressing` 11/11 (`freemode` now switches the teleport to its list with V: since the map view its Down chose
  the map's first place). Photographs: `data/proof/vice-city-keys-2026-11-30/`.
- **The game's controls by the keys' places** (`revc-orthros-key-positions.patch`, 2026-11-30, the owner: "que ça
  marche pour tout le monde, comme ça pas de galère"): every key of the game's controls — the defaults and the keys a
  player chooses in the controls' pages: walking, the vehicles' keys, jump, crouch, the looks, the Action… — is read by
  its place on the keyboard, as modern games do: W A S D forward, left, back, right on a US keyboard are Z Q S D on an
  AZERTY, the same places on a QWERTZ. `sdl2.cpp` gives the game, for the letters', digits' and signs' keys, the
  character the US layout has at that place (SDL's scancode: the page's `KeyboardEvent.code`); the other keys (arrows,
  F1-F12, the keypad, Shift…) are the same on every layout. **Text keeps the characters typed** (`RsKeyText`, beside
  the place, skeleton.h): the cheats' reader (GODMODE typed on an AZERTY, its M on the key right of L), the chat, the
  grids' search field, the lobby's names (SDL's text events) — and the lettered keys of Orthros' windows, which their
  footers name: F the search, C the colour, V the view, S the sort, G men / women, J drop. The letter shown is the one
  read, on any layout (the same places on AZERTY and QWERTY anyway); the window keys 0-3, 9 and Tab stay read by their
  place (an AZERTY's digits need Shift). **Names**: the controls' pages and the game's texts that name a key
  (`~k~~…~`) show the character the player's keyboard has at the place (`RsKeyPlaceName`: Z for forward on an AZERTY,
  "," for a key at a US M), the digits as themselves (their keycap). The page asks Chrome for the layout
  (`navigator.keyboard.getLayoutMap()`, `src/web/keyboard-layout.js`) before the engine starts and gives it as
  `Module.orthrosKeyLayout`; without it a letter's name is learnt from its first press (SDL's keycode), US names until
  then. **Saved controls** (reVC.ini, gta_vc.set) load as before, moved once (`KeysByPlace`, the ini's `[Controller]
  KeysByPlace=1` since): a key that is the action's default is now its place (an AZERTY's ZQSD at once, whatever its
  file says), a key a player chose (one not the default) moves to the place of the key that types that character on
  the keyboard of the first start after the change — an AZERTY player's forward chosen on Z stays on that Z, a key
  chosen on M stays on M; a player who chose keys on another keyboard than the one used that day gets them where that
  one types them (the controls' pages show where). Test state: `keyNames` (the names of forward, left, back, right,
  the Action, a vehicle's enter, look left and right), `pad` (the Action, the looks as the game reads them). Checked by `mmo-check --scenario freelayout` (the page's layout and events an AZERTY's) and
  `freekeys` (a US keyboard's names).
- **The help** (0; the `HELP` code until 2026-11-30), titled "HELP" / "AIDE": the game pauses under a list of Orthros'
  keys first ("Orthros' keys" / "Touches d'Orthros": 0 Help, 1 Garage, 2 Dressing, 3 Arsenal, 9 Teleport, Tab
  Inventory and map — a key's line clicked opens its window), then 62 codes — the game's 61, the original's and reVC's own
  (`KANGAROO`, `CARSAREHELI`, `SPIDERCAR`; not its debugging ones), and Orthros' `GODMODE` (below) — by
  kind (weapons and health, police, vehicles, traffic and driving, weather and time, pedestrians, Tommy, other),
  sorted, each with what it does, in English or French as the game (the French accents at the codes the game's French
  text uses). The game's fonts and colours: the menu's pink title, the HUD's blue for the kinds, the codes in white,
  their effect in the menus' pink; two or three columns and a size to fit the screen. The mouse is free over it (the
  system's cursor, the page's pointer lock released): the code under it has the menus' green selection behind it, and
  a click closes the list and gives the code's letters to the cheats' reader as if typed (the 0 key's line only closes
  the list); that click is not the game's until released, and the mouse's moves over the list do not turn the camera.
  0 again, Enter, Backspace or Esc close it — at the key, whatever the frame rate, and that Esc does not open the
  pause menu.
- **GARAGE** (D137, `src/extras/orthros_garage.cpp`), the 1 key (or its line in the help's list clicked; the `GARAGE`
  code until 2026-11-30): every vehicle of the game one drives — 100, the airport's train, the wrecked
  Dodo, the police's piloted helicopter and the four remote-controlled toys left out — in 17 kinds by what a vehicle is,
  never the pack it comes from (`revc-orthros-cards-collections.patch`, the owner's wish of 2026-11-30: "toutes les
  voitures de course dans voitures de course, avion dans avion etc., pas de séparation en fonction du mod/extension"):
  sports cars, muscle cars, saloons and coupes (limousines among them), classic cars (before the 1970s), 4x4s and
  off-road (the quad too), vans and pick-ups, trucks and buses, race cars (the stadium's, the NASCAR stock cars, the
  bangers, the go-kart), motorbikes, police, military vehicles, ambulances and fire trucks, taxis and services (armoured
  vans, ice cream vans, hearses), carts and machines (golf cart, baggage tug, forklift, bulldozer, lawn mower), boats,
  helicopters, planes — two-wheelers, boats, helicopters and planes by their type, whatever they are for (a police
  helicopter a helicopter); cars and trucks by what they are for, else by their body; each vehicle in one. The game's own
  in the garage's table (`builtinVehicles`), an added one's by its `vehicles.dat` line (its recipe fragment's `kind`).
  A vehicle's family — what its figures and notes are — comes from its type (its definition's and its handling's flags:
  the game's helicopters are "car"s flying by their handling, the Skimmer a boat that flies), never from its kind: in
  r26 the VCS helicopters, in a pack's kind, showed land figures and "4 roues motrices" (copied from a car's handling's
  drive) — four-wheel drive and sand now told of land vehicles only. The engine publishes `garage.audit` (each vehicle
  its data contradict: a type its kind does not take, four-wheel drive or sand off the land, a siren, the ice cream
  tune, an armoured van's or a water cannon the game's code does not give it — its model's or its role's —, the army's
  note out of the military kind): empty. Sorted by the game's own names (its text: French names in French), over the game
  paused as the help's list is (the same list machinery: a `List` that draws itself — `draw`, `key`, `click`, `wheel`,
  `closed`). Two views, switched with V or the "View: Grid | List" buttons at the top left, the view, the tab and the
  order kept for the session (`revc-orthros-garage-grid.patch`, a trial of the grid asked by the owner on 2026-11-29) —
  and since 2026-11-30 a third, "Tuning", the vehicle the player is in tuned with Vice Extended's parts and settings
  (`revc-orthros-vext-tuning.patch`: "Vice Extended's tuning" below):
  - **the grid** (the first view): a card for each vehicle — its picture, its name in the game's heading font, its
    mass and seats, its top speed, acceleration, braking and grip as bars (power for boats and aircraft) —, as many in
    a line as fit the screen's width; above them the tabs, every vehicle ("All", by kind under the kinds' headings) or
    one kind (a click, Tab and Shift+Tab), and the order, by name or by top speed (S, or the "Sort" buttons: land
    vehicles by their top speed, then boats and aircraft by their power); scrolled with the wheel, the scrollbar, the
    arrows, Page Up/Down, Home/End. Still cards since `revc-orthros-cards-still.patch` (2026-11-30: no vehicle turning
    in a card); the card under the mouse, or chosen with the keys (the arrows, Page Up/Down, Home/End), is the
    selection — lit and framed in pink since `revc-orthros-cards-hover.patch` —, Enter or a click makes its vehicle.
    Each picture is in the colours its vehicle will come in: its first ones in the game's list for it, the
    next ones for the lit card with C (kept for the session, the picture made again in them — the one before shown
    meanwhile —; the list's preview and the vehicle made take them too). Under its figures, what is special about it
    (the owner, 2026-11-30: "je veux voir écrit sous chacun les particularités du véhicule"; the cards 114 units high,
    16 more than the cards' module's), short, at most two lines narrowed to fit, cyan, nothing for a vehicle with none:
    the list's notes (armed — machine gun and rockets, machine gun, cannon —, bullet and blast proof, siren, water
    cannon, lands on water, seaplane, the ice cream tune, army, armoured van, TV news, Love Fist's limousine, the Cuban
    gang, golf cart, baggage tug, sailing and fishing boats, the stadium's race and derby cars, the missions it starts
    but in the shared world) and, since then, what the game's data and code tell: four-wheel drive ("4 roues
    motrices", its
    handling's drive: Comet, Deluxo, Infernus, the Landstalker, Mesa, Patriot, Rancher, Sandking, Bobcat, Walton,
    ambulance, Barracks, FBI car and Rancher, police car, Rhino, baggage tug, Caddy, Cuban Hermes, Burrito gang van,
    Love Fist's limousine), off-road in sand (its handling's flag, half the sand's drag: the BF Injection, the Sandking),
    the Voodoo's hydraulics (`CAutomobile::HydraulicControl`: the horn raises it, it hops), the taxis' jump on the horn
    once their missions are done (`CVehicle::bAllTaxisHaveNitro`: the Taxi, Cabbie, Zebra and Kaufman cabs, told only
    then), the Rhino blowing up the vehicles it rams (`BlowUpCarsInPath`). The pictures: each vehicle drawn once into a
    texture of its own kept for the session
    (a camera of the garage's own — `rwRASTERTYPECAMERATEXTURE` and a depth buffer the pictures share —, put where
    the game's camera is with a view window as narrow as the screen's for that many pixels, in the world only while it
    draws, for its lights), its model let go at once: the streaming keeps a few vehicles loaded, not a hundred
    (`desiredNumVehiclesLoaded`). They are made a few at a time (four models asked at once, four pictures drawn a
    frame at most), at the start of a frame (`GarageProcess`, before any of the game's cameras draws), those of the
    cards shown first, then the two lines after them and the one before; a picture whose model could not be read
    (30 s and 300 frames) is tried again at the next opening; the cards' size changed (a window resized): made again;
  - **the list**: at the left the list (the wheel, Up/Down, Page Up/Down, Home/End, Left/Right a kind; land vehicles
    with their top speed, km/h in French, mph in English); at the right the vehicle under the mouse (or chosen with the
    keys) turning slowly in a preview (a full turn in 18 s from its picture's angle; the list's may turn, the grid's not:
    the owner, 2026-11-30), in the colours it will have (C or a click on the preview: the next of its colours from the
    game's `carcols`, its card's too), its name, its kind, its figures from the game's handling data — top speed,
    acceleration, braking and grip as bars against the list's best land vehicle (power for boats and aircraft), mass,
    seats, drive, gears, engine — and what is special about it (the grid's notes in full but its drive: armed, siren,
    floats, the missions it starts — not in the shared world, which has none —…).

  A click on a vehicle (or Enter) closes the garage and makes it in front of the player (of
  the player's vehicle when there is one), its driver's side turned to him, unlocked, on the ground there or on the
  water above it — wherever that is: a plane on a roof is the player's choice —, counted as a cheat in a story game.
  The list's preview asks the game's streaming for the model (a priority request, as the scripts' — read before the
  traffic's —, a bike's animations asked and kept with it — as a mere dependency they were dropped again before the
  bike's turn: its preview never ready while the game ran —, not removable while asked, referenced while shown, four
  kept besides the pictures' four; the game paused, the garage reads its requests itself — `CStreaming::Update` does
  nothing while paused; a step a frame, two for each of its two channels while pictures are made: a channel reads one
  vehicle at a time —; a model given up before it came — a picture's when the garage closes, a preview passed — has
  its request withdrawn, else those priority requests, which a vehicle's made deletable keeps in the queue, were read
  before the vehicle chosen; a vehicle chosen before its model is in is made as soon as it is), draws a
  copy of it in front of the game's camera over a cleared depth buffer, without its lower details, damaged parts or
  blurred blades, the left wheels turned as the game's cars have them, framed by its drawn parts' vertices (their
  bounding spheres, first, made a car as tall as it is long: small in a wide panel), in the menu's light (the shared world's skin
  preview's helpers, now `OrthrosExtras::PreviewCamera` / `BeginPreviewLight`; `PreviewCamera` takes another camera,
  the pictures', and tells the size of what it draws into).

  The grid is a module of its own since `revc-orthros-cards.patch` (2026-11-29, after plus-r6's patches):
  `src/extras/orthros_cards.h/.cpp` (`OrthrosExtras::Cards`), shared by every grid of the edition — the garage's,
  DRESSING's, ARSENAL's. It owns the choices at the top left (buttons after their name, each with its letter), the
  tabs, the lines of cards and their headings, the scrolling, keys and mouse, the selection, the pictures (each item's
  drawn once into a texture of its own by the module's camera, kept for the session; four models asked at once, four
  drawn a frame, the cards shown first) and the state the checks read; the caller gives a `Cards::Spec` — its items'
  order and headings, what a card shows under its picture, its models (`model(item, USE_PICTURE | USE_DONE)`: asked,
  let go) and their drawing into a picture (`render`), a note after a heading and in each tab if it has one
  (`headingNote`, `tabNote` and the room `tabNoteWidth`: ARSENAL's weapon carried of each kind) — and keeps its own list
  over the game (the garage its list view beside the grid). The garage on it behaves as before (`mmo-check --scenario
  vehicles`). Still cards since `revc-orthros-cards-still.patch` (API version 3, 2026-11-30, the owner: "désactive les
  animations qui font tourner les éléments de la grille quand on les sélectionne, aucun changement entre un élément que
  la souris survole ou pas"): no live model any more (`USE_LIVE`, `Turn`, `Hold` and the test commands `garageturn`,
  `dressingturn`, `arsenalturn` gone), the card under the mouse drawn as any other — its picture, its ground, its texts
  —, nothing selected under the mouse nor by the wheel; a click on a card selects and chooses it. The selection is what
  Enter chooses: the keys move it (the arrows, Page Up/Down, Home/End, Tab, a choice's letter; a caller's own key
  acting on it, the garage's C) and it is framed then — a pink frame inside the card's edges, nothing else of the card
  changed (`marked` to the caller: the garage's colour hint) — until a click (`keyed`, published). `Redraw` makes an
  item's picture again (the garage's colours), the one before shown until the new one is drawn.
  The card under the mouse selected again since `revc-orthros-cards-hover.patch` (API version 5, the same day: the
  owner meant the turning, not the light — "le fait que ça mette en couleur ce qu'on survole, faut garder ça"): as
  before version 3, the card under the mouse is selected when the mouse moves (`Draw`'s `moved`, the caller's
  `MouseMoved`) or when the grid glides under it after the wheel (`wheeled`; a key, the scrollbar or a list built again
  end it), over the part of it shown only (a line cut at an edge: not over its hidden part); the keys move the
  selection, the mouse takes it back when it moves. One selection, always shown: lit — its ground green, a pink frame
  inside its edges, its texts lit by the caller (`lit` to `card`: the garage's colour hint and mass, the dressing's
  category, the arsenal's clip line) —, what Enter, C and a click act on. Still: its picture stays the one made, no
  model asked for it. `keyed` is gone: with the mouse selecting again, a frame for the keys' selection only would show
  nothing for the mouse's while C and Enter act on it — the confusion the owner saw.
  Scrolled to the pixel as a web page is since `revc-orthros-cards-scroll.patch` (2026-11-29, the owner's wish — "on
  dirait qu'il n'y a plus rien alors qu'on peut encore défiler" —, API version 2): the scroll and its target in the
  game's units, each line's top known; the wheel adds a notch (60 units, about half a card's line) to the target —
  notches add up —, the scrollbar's thumb dragged sets both while the button is down (the track clicked: the thumb's
  middle brought there), the arrows, Page Up/Down, Home/End move the selection and glide to keep its card whole (with
  its heading when it is its first line); the scroll glides to its target in real time, whatever the frame rate —
  each frame the way left shrinks by exp(-dt / 70 ms), there within a twentieth of a unit. The lines shown even in
  part, cut at the area's edges, top and bottom, by a GL scissor (glScissor in the framebuffer's pixels from the
  viewport, nothing over the tabs nor the footer; the texts written before — the choices, the tabs — drawn first with
  `CFont::DrawFonts`, the cards' own before the cut ends: the game's texts are buffered until then; librw keeps no
  scissor state, only scissoring a sub-raster's clear). The cards' places, clicked and published, are the parts shown
  (until API version 3 the card under the mouse was selected when it moved or the grid glided under it after the
  wheel). Published: `scroll` {at, target, max, content, view, area, dragging, lines, bar, thumb, ease,
  stamp — the wall time of the glide's last step}; `cardsease <ms>|off` holds the glide's time constant for the
  checks. `mmo-check --scenario scroll` (the dressing's grid: a notch glided to in real time — the way left against
  exp(-dt / 1.5 s) between published states —, the card it brought under the still mouse selected, notches adding up,
  the thumb dragged, End and Home, half way cut at both edges and photographed, a cut card hovered — selected, lit and
  framed; the mouse over a cut card's hidden part selects nothing — then clicked). The garage's list view keeps its
  own row scrolling.
  The pictures' depth (`librw-clear-depthmask.patch`, vendor/librw, 2026-11-29): the second to fourth pictures made in
  a frame were drawn without writing depth — librw's `clearCamera` put GL's depth mask back to the write state last
  asked (`rwStateCache.zwrite`: off, the previous picture's preview light ended in the menus' states) instead of the
  one its state cache last flushed (`oldGlState.depthMask`: on), so the next draw asking for depth writes flushed
  nothing —: a model's triangles in its mesh's order, a skin's back of the head and of its clothes over its face and
  front (the owner saw Tommy's faces darkened, Alex Shrub's, Jezz Torrent's, Kent Paul's...) until the card was lit and
  drawn live (live models gone since API version 3). librw now puts back the mask GL had; every picture of every grid
  (garage, dressing, arsenal) is drawn with its depth. `mmo-check` photographs each grid as it opens, before any hover (`garage-before-hover`,
  `arsenal-before-hover`, `dressing-all-before-hover`: the faces' check by eye).
  A search field in every grid since `revc-orthros-cards-search.patch` (API version 4, 2026-11-30, the owner: "ajouter
  une fonction de recherche textuelle dans les grilles, que ce soit garage, arsenal ou dressing"), the module's — a
  caller only tells what each item is found by (`Spec::words`: `Words::Add` of its name as shown, its model's name, its
  kind's — heading's and tab's — names and, the garage's, what is special about it; the dressing's "homme"/"femme" and
  its buttons' words; in the language shown, an item never found by a word it does not show but its model's name). The
  field sits after the choices, as dark as their buttons, the menus' standard font: a magnifier drawn (the game's fonts
  have none), the text typed — its end kept in view — or "Rechercher (F)" / "Search (F)", a blinking caret and the
  pink underline of the tab shown while it has the focus, a cross that empties it, and after it the count found
  ("3 résultats (+2 ailleurs)": those the tab and choices hide). Filtered as it is typed: each word typed must start one
  of an item's words, in any order, case and accents aside (both folded to lower-case ASCII: the game's text through
  GameText's mapping read backwards, UTF-8 through Latin-1); the headings left without a card go, the lines close up;
  nothing found, a word in the grid ("Aucun résultat pour" and the text typed in white, how many the tab and choices
  hide, Backspace and Esc).
  The choices made:
  - **Its scope**: a search starts from every kind — the first tab, "All", is shown when the first letter is typed —,
    a tab clicked then (or Tab) narrows it; the choices stay as the player set them (an order, DRESSING's men or women:
    a filter the player chose), what they hide counted after the field and in the "nothing found" word. The first card
    found is selected and framed at each letter: what Enter chooses unless the keys moved it.
  - **The keys**: the grids' letters are shortcuts (C, S, V, G…), so the field takes the keyboard only once asked: **F**
    (Ctrl+F too, the browsers' habit — SDL keeps that one from the browser's own find) or a click on it. With the focus,
    every key is the field's (`ListSearchKey`, called by `ListKeyDown` before the list's own): the letters, digits and
    the rest are written from the text the keyboard types (SDL's text events, `ListTextInput`: an AZERTY's "é" on the 2
    key, a dead key's accent), never a shortcut, never Orthros' windows' keys (`WindowKeyDown` leaves 0-3, 9 and Tab to
    the text while `ListTyping()`), never the cheats' reader nor the game (the list takes every key); Backspace rubs the
    last one out (never closing the list), the arrows, Page Up/Down, Home/End and Tab still move in the grid, Enter
    chooses the card selected, Esc empties the field and takes the focus away, then (empty) closes the list. Without the
    focus, the shortcuts are back; Esc and Backspace empty a field that holds text before closing the list. The mouse
    works as before: a click elsewhere takes the focus away, the cross empties the field. The footer says it: "F :
    rechercher" among the list's keys (`ListFooter`), the field's keys while it has the focus.
  - **Kept?** Forgotten when the list closes (`Close`): the garage and the dressing close on their choice, the next
    opening shows the whole grid again — a filter left from before would hide cards without the player asking. The tab
    the search showed (All) stays the grid's, as a tab clicked does.
  Published (the grid's state): `search` {text (UTF-8), focused, results, hidden, field, clear}. Checked with
  `mmo-check --scenario freesearch` (alone, the free mode) and `--scenario search` (B in the shared world): F and
  "sabre" in the garage (its S written, the order kept; the Sabre and the Sabre Turbo; Enter makes the first), a click
  and "méca" in DRESSING (its é sent as an AZERTY's 2 key: the dressing stays open; the mechanic alone; Esc, Esc), Ctrl+F
  and "fusil" in ARSENAL (seven shotguns and rifles from every kind, "fusilx" nothing, Backspace, Right and Enter give
  the second, the grid open; Esc, Esc).
  **Favourites and extensions** in every grid since `revc-orthros-cards-collections.patch` (API version 6, 2026-11-30,
  the owner: "un badge, en haut à gauche de chaque carte, qui dit de quelle extension ça fait partie", "un nouveau filtre
  par extension, où 'tout' est sélectionné de base", "une petite étoile en haut à droite de chaque carte", "favoris, qui
  devra être la première catégorie affichée quand on appuie sur 'tous'"), the module's — a caller tells each item's id
  and the grid's name in the favourites' file (`Spec::id`, `Spec::favourites`) and each item's extension
  (`Spec::extension`: an id of `data/orthros/extensions.dat`, its data's — `vehicles.dat`'s eighth field, `skins.dat`'s,
  `weapons.dat`'s `ext=` —, never a model's name in the code). GARAGE, DRESSING and ARSENAL have both:
  - **The star**, at each card's picture's top right: a click puts it or takes it off without choosing the card (the
    card clicked kept where it is on the screen, the cards built again under it); Space — or `*`, the keypad's too — on
    the selected card (Space is not one of the grids' letters — C, S, V, G, F —, nor a window's key — 0-3, 9, Tab —; the
    search field, focused, writes it). The garage's list view: Space on its vehicle, a star before its name.
  - **The favourites** under the first tab ("All"/"Tous", "Toutes"), first, under a heading of their own (a gold star,
    "Favourites"/"Favoris"), in the order shown; each item also in its kind — two cards, one item: the selection is a
    card's place (`Grid::at`), lit once —; taken off either copy, it leaves both. A heading of the first tab's name
    after them when the order has none of its own (sorted by speed, by damage). Under another tab, the stars only.
  - **Kept** in the player's profile: `userfiles/orthros_favourites.txt` ("<grid> <id>" a line, every grid's; read at a
    grid's first opening, written at each star, an id the grid does not know kept), a file the engine writes as its
    settings, so the page keeps it in the browser and on the account (`profile-keeper.js`: saved once the engine closes
    it) — solo, the free mode and the shared world alike (one profile).
  - **The badge**, at each card's picture's top left: its extension's short name (`extensions.dat`'s badge: VCS, LCS, SA,
    Warriors, Bully, Réelle, HD, Mod… — the HUD's blue line under it, on the menus' dark ground); none for the game's own.
  - **The filter** "Extension :" after the choices (before the search field), "Tout" at first: a button — the option in
    force, its badge's name, an arrow —, green when one extension is chosen; a click opens its list over the grid (each
    option's full name and its items' number: Tout, Natif — the game's own —, then each extension of the grid's items in
    `extensions.dat`'s order; Up/Down, Enter, Esc while it is open; a click elsewhere closes it), X (Shift+X) the next
    (previous) option. One extension shown, in every tab: with the tab, the choices (the order, DRESSING's men/women)
    and the search as they are — they narrow it further, the search's "elsewhere" counting what the filter hides —, the
    favourites' heading too; a tab without any of it gives way to "All" when the extension is chosen; kept for the
    session as the tab. Shown when the grid's items come from two of them at least.
  - **No underline** under the tab shown (the owner: "des underscores autour du nom de la catégorie, pas utile, la
    coloration suffit"): pink, as before; the search field's focus keeps its line. The headings' line (a rule across
    the grid under each kind's name) moved under their letters: touching them, the spaces between their words showed
    as underscores too ("muscle_cars").
  Published: each card `[name, l, t, r, b, favourite, extension, [star l, t, r, b]]`, `first` (the cards' first items, a
  heading "#favourites", "#all" or the caller's "#<id>"), `favourites`, `filter` {value, shown, open, button,
  options [[value, count, l, t, r, b]…]}. The footer: "Espace : favori", "X : extension" after "F : rechercher" (a list's
  footer narrowed to one line). Checked with `mmo-check --scenario freecollections` (alone, the free mode: below).
  **Equipped items green** in every grid since `revc-orthros-cards-equipped.patch` (API version 7, 2026-11-30, the
  owner: "si on a déjà équipé un élément, au lieu d'écrire quelque part porté, équipé ou autre, on change le fond de
  l'item sur la grille : au lieu de bleu on met vert"): a caller tells what the player has now (`Spec::equipped`) —
  ARSENAL every weapon he carries (any weapon slot, not only the one in his hand), DRESSING the skin he wears, the
  GARAGE the vehicle he is in (its card, and its row in the list view), the tuning view the parts on his car (each
  kind's "none" when it has none) —: its card's ground and its picture's ground green instead of the menus' blue; the
  words that said it are gone ("Porté", "Sur vous : N", "Sur le véhicule"). Green means only that: the selection — the
  card under the mouse or the keys' — is its pink frame and a lightened ground (slate; a lighter green on an equipped
  card), the list view's selected row likewise (and a pink edge). What is special about an item is said in blue under
  its figures, the vehicles' and the weapons' alike (`Cards::DrawNotes`: short notes one after the other, two lines at
  most, narrowed to fit): ARSENAL's cards 114 units high as the GARAGE's, an Orthros weapon's special ("Grenades de
  40 mm", "Missiles à guidage"… — yellow over its picture until then) and the rounds carried of a gun ("150
  munitions"); ARSENAL's checks after its headings' and tabs' names (the weapon carried of each kind) stay. Published:
  each card's ninth value, `equipped` (0/1). Checked with `mmo-check --scenario freeequipped` (alone, the free mode).
  **The pictures' survey** since `revc-orthros-native-map-pictures.patch` (API version 8, 2026-12-01, the owner: "il
  manque une miniature dans le menu arsenal pour batte cloutée, peut-être pour d'autres aussi, à vérifier"): the test
  command `cardssurvey on` has a grid make the picture of every card it lists (its tab's: under "All" every item it
  offers), not only the cards shown, and read each back as drawn (`RwRasterLock` of its camera texture: the pixels drawn
  over the transparent ground counted, the box they fill measured) — `survey` in the grid's published state: the items,
  the pictures read, the counts, those given up on with the time it took (at once: absent or refused; after the
  grid's wait: too slow), those drawn empty or a speck (under 5 ‰ of the picture, or spanning under 30 % of it), those
  not made yet, the least drawn, the slowest. Nothing changes without the command. Checked with `mmo-check --scenario
  freepictures` (alone, the free mode: the ARSENAL, the dressing, the garage and a Sabre's tuning).
- **DRESSING** (`src/extras/orthros_dressing.cpp`, `revc-orthros-dressing.patch` after the cards' patch; its cards 1.3
  times larger since `revc-orthros-dressing-fix.patch`, the owner's wish: 99 x 125 units at least, the picture 94
  high, two lines and their headings on a screen — its own `Cards::Spec` sizes, the garage's and the arsenal's
  kept), the 2 key (or its line in the help's list clicked; the `DRESSING` code until 2026-11-30): every skin of the
  shared world's list (`mmo_skins.cpp`: 168 — Tommy's outfits, the story's characters, police and services, gangs,
  jobs and extras, Vice City's people, each with its English and French names) in a grid of cards (the module above),
  over the game paused as the help's list (not in the shared world, where it is everyone's as the garage). Tabs: every skin
  (under its categories' headings) or one category; the choice "Show: All | Men | Women" ("Afficher : Tous | Garçons |
  Filles", G); the list's order (by category, Tommy's outfits in the game's order, the others by name in the language
  shown); tab and choice kept for the session. A card: the skin standing in its idle stance (the picture: the stance's
  start, 20° from facing), its name, its category and gender — "Worn" ("Porté") on the one worn, selected at the
  opening —; still cards since 2026-11-30 (the module above): no skin turning, each skin's model let go once its
  picture is drawn; the card under the mouse, or chosen with the keys, lit and framed (API version 5). A click (or
  Enter) closes the grid and dresses the player in that skin as the shared world's session dresses a character
  (`OrthrosMmo::Session_Dress`: Tommy's outfits and the story's characters in the player's own slot, the way the game's
  scripts change his clothes; a pedestrian as the game's random look cheat does), counted as a cheat in a story game;
  refused in a vehicle ("Get out of the vehicle first"). In the shared world the skin chosen is the character's: told
  to the others at once (`PLAYER_INFO`), kept on the account by the server, worn again at the next join and respawn.
  In a saved game (story or free mode) it is kept: the game saves the player's model and its name — the player's own
  slot reloaded under that name —; for a pedestrian, which the game's load used to drop (it made the player in its own
  slot again: the random look cheat's look was lost as well), Orthros' load puts the player back in it (`CPools::
  LoadPedPool`, under `ORTHROS_EXTRAS`). The skins' models are not the game's streaming's (paused under the grid): the
  skins' module reads them from the game's archives itself without blocking a frame, as the lobby's appearance picker
  does (`Skins_ModelState` / `Skins_DrawModel`: twelve kept, the picker's and the grid's, let go when the grid closes).
  Checks: `tools/re3/mmo-check.mjs --scenario dressing` (two players: the grid not paused, the Women button, the
  pictures, a card under the mouse — nothing changed: its picture's pixels, the selection —, worn by B, seen by A) and
  `--scenario freedressing` (alone: paused in the free mode, a pedestrian worn, saved, reloaded, still worn: 240 s, most
  of it the free mode's start). Test commands `dressingmenu`, `dressingpick <model>`, `dressingwear <model>`, alone
  `dressingsave <slot>` (the game saved as the pause menu's "Save Game" does); state key `dressing`.
- **The inventory**, the **Tab** key while playing (I until 2026-11-30; `src/extras/orthros_inventory.cpp`,
  `revc-orthros-inventory.patch` after the cards' and DRESSING's patches, 2026-11-29; its map since
  `revc-orthros-keys.patch`), in the story, the free mode and the shared world: over the game paused as the help's list is (the same list
  machinery, a `List` that draws itself; in the shared world the game goes on and the player's controls are off while
  it is open), titled "INVENTORY" / "INVENTAIRE":
  - at the left the player as he is — the skin he wears (the model in his slot: an outfit, a cheat's character, a
    shared world's skin), seen from the front in its idle stance, drawn by the skins' module as DRESSING's cards are
    (`mmo_skins.cpp`: the model and `anim/ped.ifp` read from the game's files, `Skins_ModelState` / `Skins_DrawModel` /
    `Skins_FreeModels`, over the game's world on a cleared depth buffer) —, its name from the skins' list (Tommy's
    outfits by the game's own texts, English or French), his health and armour;
  - at the right a card for each weapon he carries, in the game's order (its weapon slots, the fists first), two
    columns: the HUD's icon of the weapon (the texture named after its model in its own dictionary, the HUD's fist),
    its name and kind (`src/extras/orthros_weapons.cpp`, the module of a weapon's name, kind, figures and icon, the
    arsenal's too — since `revc-orthros-arsenal.patch` the game's own names, ".357", "Uz-1", "Kruger"…, and the
    arsenal's figures), its ammo and clip (a melee weapon's none; "Empty" for a gun without rounds; the clip of a gun
    that holds more than one round), its damage, range and rate of fire as bars (the cards' module's, `Cards::DrawBar`)
    against the best of the game's weapons, read from the game's own data (`data/weapon.dat` as `CWeaponInfo` holds it,
    the ARSENAL bullet: a shot's damage, a shotgun's pellets counted; the rate a shot each loop of the firing animation
    or each firing delay when longer, a reload after each clip; the game's data has no accuracy figure for its guns),
    the one in hand marked "IN HAND";
  - the card under the mouse (or chosen with the arrows) is lit with the menus' green; a click on it (or Enter) takes
    its weapon in hand, as the game's own switch does (an attack or aim given up first); its "Drop" / "Jeter" button
    (or J, or Delete) drops it: out of the inventory — the weapon in hand first changed for the next one with ammo
    below it (the game's rule when one runs out), else above it, else the fists —, on the ground 1.8 m in front of him
    (out of reach: the game's pickups are taken within 1.34 m; a wall there: around him as a dead ped's weapons land,
    `CPed::CreateDeadPedPickupCoors`) as a dead ped's weapons are: a `PICKUP_ONCE_TIMEOUT` pickup of the weapon's model
    with all its rounds, there 20 s of play, taken again by walking onto it. The fists are not dropped, nor anything in
    a vehicle (a dead ped's weapons stay in its vehicle too: a line under the cards says so), and an empty gun leaves no
    pickup (a dead ped's leaves none). Tab, Esc or Backspace close it.
  - at the right the map of Vice City (`revc-orthros-keys.patch`): the pause menu's whole, in a square as high as the
    player's picture at most, the player's arrow on it — the teleport's map module (`orthros_map.cpp`,
    `Map::DrawWhole`: the menu's tiles by `DrawMapTiles`, the menu's "You are here" arrow, its blinking and shadow,
    sized to the square, without its words) — and under it the name of the place he is in, the game's own (the zone the
    HUD names) and the game's "You are here" ("Vous êtes ici"). No markers: the teleport's places are the 9 key's.
    The three panels — the player, the weapons, the map — side by side, centred, the map as wide as the screen leaves
    it; on a screen too narrow for a map of 180 units (4:3), all of them scaled down together, their fonts too.
  - Tab (the key's rules: "Orthros' keys" above) is refused while the game holds the player (a cutscene, a fade). The
    letters typed while the inventory is open stay the cheats' reader's; the inventory closes once a code is taken.
  - In the shared world it is everyone's: the weapon dropped leaves the character (its account's state saved within a
    second, as for any change of weapons) and its pickup is the shared world's, as a dead ped's (`OrthrosMmo::
    PickupCreated`: told to the players within 300 m, up to 9,999 rounds; the first one on it takes it, claimed from
    its maker). Test commands `inventory` (any player's) and `invgoto` (the player on the last weapon dropped, an
    administrator's); debug key `inventory` (its cards' and Drop buttons' places, the last drop and its pickup:
    `live` / `gone`). Checked 2026-11-29 with `tools/re3/mmo-check.mjs`: `--scenario inventory` (two players, `--admins`:
    A's M4's Drop clicked, the world not paused, the M4 and its rounds 1.8 m in front of A, seen by B, B on it takes
    them, A's pickup gone; 10/10 in 45-62 s, the inventory's own steps ~20 s after the joins) and `--scenario
    freeinventory` (alone, the free mode: `THUGSTOOLS`, Tab over the paused game, the skin ready, the pistol's card under
    the mouse and Enter, J, another weapon in hand, closed, the player on the pickup takes the pistol and its rounds
    again; 7/7 in 58-85 s, its own steps ~20 s after the free mode's start and fade); photographs in
    `data/proof/vice-city-inventory-2026-11-29/`; the map: `data/proof/vice-city-keys-2026-11-30/`.
- **ARSENAL** (`src/extras/orthros_arsenal.cpp`, `revc-orthros-arsenal.patch`), the 3 key (or its line in the help's
  list clicked; the `ARSENAL` code until 2026-11-30): every weapon one holds —
  33 of the game's: the fists, the rocket launcher's rocket, the remote grenades' detonator (given with them, the first
  one thrown) and the Hunter's cannon left out; with `revc-orthros-new-weapons.patch` Orthros' 52 too, in their kinds'
  tabs ("Orthros' weapons" below) — in a grid of cards (the garage's, `orthros_cards.h`) over the game paused as
  the help's list is (not in the shared world). Tabs above: every weapon ("All", by kind under the kinds' headings), melee
  (11 — the brass knuckles, the bare hands' weapon slot in `weapon.dat`, among them since 2026-11-30: before, in no
  tab), pistols (2), submachine guns (4), shotguns (3), assault rifles (2), sniper rifles (2), heavy weapons (4),
  explosives and thrown ones (4), other (the camera) — the kinds are the game's weapon slots —; the order by name, damage, range or rate of fire (S, or the
  "Sort" buttons; the highest first); the wheel, the arrows, Page Up/Down, Home/End, Tab and Shift+Tab. Each card: the
  weapon's picture (its model as the game draws it in a hand — the one the game gives the weapon to, its pickup's: the
  remote grenades' is the `bomb` model —, the minigun with its barrels where `CPed::Render` puts them), and from the
  weapons' module (`orthros_weapons.h`, the inventory's too) its name (the game's own text when it has one — `PISTOL`, `UZI`, `RUGER`…, French names in French —, else Orthros' in English and French:
  brass knuckles, golf club, nightstick, remote grenades, tear gas, Molotov cocktails, rocket launcher, flamethrower,
  M60, minigun, camera; fists for the inventory), its clip and reload ("hand to hand", "thrown" or the camera's film otherwise), and its damage,
  range and rate of fire as bars against the arsenal's best, from the game's data (`weapon.dat`, `CWeaponInfo`): the
  damage of a shot, a shotgun's pellets counted (`CWeapon::FireShotgun`'s 3, 3, 5: "5 x 120"); the range in metres;
  the rate of fire as the shots a minute a player keeps up, its reloads counted — a shot each loop of its firing
  animation (the loop's start and end, 30 frames a second), or its firing delay when longer or when it has no loop —,
  none for melee and thrown weapons and the camera. What the player carries of it shows at the picture's top
  ("Carried: 150", "Sur vous : 150"). Still cards since 2026-11-30 (the cards' module): no weapon turning (the lit
  card's "Replaces:" line gone with it: the kinds tell it — not back with the light); the card under the mouse, or
  chosen with the keys, lit and framed (API version 5). The weapon carried of each kind (the owner, 2026-11-30: "à côté de chaque titre de type d'armes,
  il doit être écrit, avec un symbole ou autre, si on a déjà une arme équipée de ce type ou pas"; the game has one
  weapon a slot, the melee kind two — a melee weapon and the brass knuckles —): after each kind's heading a green check
  and its name ("✔ M4", "✔ Couteau, Poing américain" — the check drawn, the game's fonts have none), a grey dash when
  none; in each kind's tab a green check right after its name when one is carried (the room
  kept in every tab, the name and its check centred together); read from the player's weapons each frame, so a weapon
  taken in the grid shows at once. A click (or Enter)
  gives the weapon — at
  once, or as soon as its models are in (asked before the rest, kept until then; given up after 30 s and 300 frames) —
  with the ammunition of the game's weapon codes (`THUGSTOOLS`, `PROFESSIONALTOOLS`, `NUTTERTOOLS`; 150 for the Uzi as
  the Tec 9, 500 for the M60 as the minigun, 10 tear gas as the grenades, 36 photographs for the camera, its film),
  as a pickup gives it (`GiveWeapon`: one weapon a slot, the one there replaced, the ammunition of shotguns, submachine
  guns and rifles kept), in the player's hand at once unless seated, with the sound of a weapon bought in a shop; the
  arsenal stays open for another one, Esc closes it. Not counted as a cheat, as the game's weapon codes are not. The
  pictures are the grid's (each weapon drawn once into a texture of its own, kept for the session); a weapon's models
  are asked of the streaming when its card is first wanted and kept while the arsenal is open (33 small models). A
  weapon lies on its side along its vertices' principal directions, each snapped to its model's axis within 22.5° (the
  flame thrower and the minigun lie askew in the hand's frame): a gun's barrel to the right — the axis nearest the
  hand's forward, where `weapon.dat` puts the muzzles — and its top up, anything else along its longest spread with
  its grip, its model's origin, at the left and below; a small one is drawn larger a little farther (in front of the
  cameras' near planes, its light's strength kept: the game's shader scales its normals with it).
- **Orthros' weapons** (`revc-orthros-new-weapons.patch`, 2026-11-30, the owner: "oui toutes les armes, go"): 71
  weapons beyond the game's 37 (52, then 19 more on 2026-12-01 — data, and `revc-orthros-more-weapons.patch` for thrown ones' collisions —), from mods' models (the `weapons` section of the mods' recipe, its fragment `tools/re3/mods/new-weapons.json`, built by
  `tools/re3/weapons.py` through the mods' tool:
  "Orthros' weapons' data" below), each one a weapon type of its own (48 and up, after the game's special types —
  health, armour… any weapon —; a byte in saves and the shared world) with its own `CWeaponInfo` — its figures, model,
  animations (one of the game's groups: pistol, Python, shotgun, Uzi, rifle, M60, flamethrower, grenade, melee…),
  slot — and acting as one of the game's weapons, its **base**, wherever the game decides by a weapon's type: how it
  fires (bullets, pellets, a rocket, a throw, a blow), its effects (flash, cases, impacts), its camera (a sniper's
  scope, a rocket launcher's), the peds' and vehicles' damage, its pickup's glow and ammunition, the scripts' "damaged by
  any weapon"; its sounds a game weapon's of its choosing (a Desert Eagle's the Python's, a nail gun's the silenced
  Ingram's). They are the arsenal's and the inventory's as the game's are (the weapons' module `orthros_weapons`: their
  names in English and French from their data, their kinds, figures, icons — the texture named after the model in its
  own dictionary —), given, carried, dropped and picked up, saved (the type's number in the save: a free game with them
  saves and loads; the game's own saves are unchanged), and in the shared world kept on the character and seen in its
  hand, their shots and projectiles seen and their damage dealt as any weapon's. Their kinds: pistols (Colt .45 M1911,
  Glock 17, Beretta 92, silenced pistol, Desert Eagle, Colt Anaconda, Equalizer, flare gun, nail gun; Makarov PM, TT-33
  Tokarev, combat pistol, vintage pistol, marksman pistol), submachine guns (MAC-10, MP5K, Skorpion, PPSh-41; silenced
  AKS-74U, APS Stechkin, AP pistol — machine pistols are the game's submachine guns, as its Tec-9 and Ingram —),
  shotguns (Atchisson AA-12, double-barrelled; assault shotgun, heavy shotgun), assault rifles (M16 Little Friend, AK-47,
  Steyr AUG, AS Val, OTs-14 Groza, SKS, country rifle, musket; AK-74, AKMS, special carbine), sniper rifles (SVD, VSS
  Vintorez, M21; Mosin-Nagant, heavy sniper), heavy weapons (M249, PKM, RPG-7, M72 LAW, heat-seeking launcher, grenade
  launcher; RPD, PKP Pecheneg), satchel charges and RGD-5 grenades (thrown as the game's grenade, their own model in
  flight, colliding as its model does — `revc-orthros-more-weapons.patch` —), a fire extinguisher, and 18 melee weapons (fire axe, chisel, hockey stick, crowbar, shovel, cane, pool cue,
  flowers, two dildos, two vibrators — hidden —, butterfly knife, switchblade, dagger, throwing knife, stun gun, spiked
  bat, bayonet). The 19 of 2026-12-01 (the owner: the ones D149 left out — "oui, go") come from the Soviet weapons' pack
  (art29: Mosin-Nagant, AK-74, AKMS, AKS-74U, APS, Makarov, RPD, TT-33), Paranoia 2's (PKP, RGD-5, bayonet) and GTA V's
  (only what Vice City and Orthros lacked: AP, combat, vintage and marksman pistols, assault and heavy shotguns, heavy
  sniper, special carbine); a real weapon once, the finest model of two kept: left out, the M4A1 (the game's M4 — the
  same carbine, the same figures —), Paranoia 2's AKS-74, AKM, APS and TT-33 (the Soviet pack's AK-74, APS and TT-33
  finer; its AKM the AK-47), GTA V's assault rifle (AK-47), carbine rifle (its M4, an HK416), micro SMG (Uzi), SMG
  (MP5), .50 pistol (Desert Eagle), sawn-off (the Stubby) and marksman rifle (an M39 EMR: an M14 as the M21 is);
  `data/proof/vice-city-more-weapons-2026-12-01/`. What some do of their own (their data's
  `special`, `orthros_weapons.cpp`):
  - the **M16 Little Friend**'s 40 mm grenade launcher under its barrel: the game's look-behind input on foot (the
    middle mouse button, Caps Lock, a pad's right stick; the camera no longer looks behind while it is in hand) fires a
    grenade where the player aims — the camera's line — on an arc, at about 45 m/s, its blast (the game's grenade's)
    where it hits a wall, the ground or a ped, or at 8 s; one every 1.5 s, 10 rounds given with it (again when given
    again), shown under the ammunition ("40mm: 9"), kept in the save;
  - the **grenade launcher** (the game's beta one): the same grenades as its own fire, aimed as a rocket launcher;
  - the **flare gun**: a flare instead of a bullet, the tear gas canister's model on an arc — a red light and corona,
    red smoke, flames in its trail —; a ped it reaches catches fire (the molotov's fire, as the shared world shows a
    blast), else it burns where it lands for 12 s, then goes out;
  - the **heat-seeking launcher**: a rocket that steers towards its target — the one locked on, else the nearest
    vehicle (or ped) within 25° of the aim and 150 m —, 6° a frame at most, the game's rocket's blast;
  - the **nail gun**: nails — no flash, no case thrown, a breath of dust, the silenced Ingram's sound;
  - the **musket**: black powder — a cloud of white smoke ahead of the muzzle, a reload of 3 s after each shot;
  - the **fire extinguisher**: a white spray where the player aims, the fires within its reach put out, no damage;
  - the **satchel charges**: thrown as the remote grenades, their own model in flight, the detonator given.
  A pistol, a rifle… without anything special is the game's weapon of its kind with its own model and figures.
  **Orthros' weapons' data**: Orthros' mods' `data/orthros/weapons.dat` (UTF-8), a line a weapon — its type, the game's
  `weapon.dat` columns (its model by its name), then `model=` its model's number (6500-6699, past the game's
  6500 — `MODELINFOSIZE` raised to 6700 —; `mods.py build` and `check` refuse an added model's number, name or
  dictionary twice, or one of the game's — every fragment's, a tool's too (`check` asks the tool's `models(spec)`:
`more_cars.py`'s 5800-5901) —: the special vehicles' 6300-6304 and the weapons' first numbers met there once; the engine makes it as the IDE's `weap` lines do, before the streaming reads the CD images' directories, so no IDE of
  its own), `txd=`, `ifp=` (the animations' file its model needs: the block of the group its line plays — a pack's line
  may play another group than the replaced weapon's, the PPSh-41's the rifle's; until 2026-12-01 the replaced model's,
  whose block the streaming loaded instead —), `draw=`, `base=` and `sound=` (an id of the game's
  weapons: `m4`, `colt45`, `rocketlauncher`…), `ammo=` (what the arsenal gives), `rounds=` (a launcher's), `special=`
  (`launcher`, `grenades`, `flare`, `homing`, `nails`, `powder`, `extinguisher`), `en=` and `fr=` (`_` for a space) —,
  their models and dictionaries in the CD image `models/orthros/weapons.img` (the mods' `mods.dat` line). Built from the
  archives in `data/installers/vice-city-mods/weapons-*` by `tools/re3/weapons.py` (`build`, or the mods' tool's
  `weapons` section): each model renamed `o_<id>`, its icon renamed after it, its textures brought to 256 pixels at most
  (mip levels dropped, else DXT1 encoded again), the vertices no triangle uses dropped (thousands in some conversions):
  9.5 MB for the 52, 18.3 MB for the 71 (the same archives give the same bytes). A pack whose icon is not in the game's
  style — GTA V's kept the icon of the weapon each model replaced (an Ingram for the AP pistol), the Soviet pack's are
  black and white sketches — has it drawn from the model (`drawIcon`, `weapons.draw_icon`): seen from its side (the
  barrel, the hand's forward X, to the right), its faces shaded flat, cyan at the top to pink at the bottom, a dark
  shadow, aslant (a long gun more), over its kind's ground (the game's icons' colours: blue melee, navy thrown, olive
  pistols, green shotguns, yellow submachine guns, orange rifles, purple heavy weapons, pink sniper rifles) in a pink
  rounded frame, 256 pixels, DXT5 — the GTA V and Soviet weapons, the flare gun and the musket among them. A weapon's type and model number are its line's place in
  the recipe: a line is never moved nor removed (saves and the shared world know a weapon by its type); a type the data
  no longer declares is no weapon (`IsWeaponType`): a save's or a character's is dropped.

- **GODMODE** (`src/extras/orthros_godmode.cpp`, `revc-orthros-godmode.patch`, 2026-11-30, the owner: "il me rend
  invincible (vie fixée au max) … quand je suis dans un véhicule, il ne se blesse pas non plus, aucun dégât"), a code
  too (typed, or its line in the help's list clicked — 0, "Weapons and health": "Invincible, vehicle too" / "Invincible,
  véhicule compris"); typed again: off. The game's own message each time: "Cheat mode ON" / "Cheat mode OFF" ("Mode
  triche activé" / "désactivé", its `CHEATON` / `CHEATOF` texts). While it is on:
  - the player takes no damage and never dies — bullets, blows, explosions, falls, fire, drowning, cars: the game's
    `CPed::InflictDamage`, `SetDie` and `SetDead` refuse it for him (`OrthrosExtras::Invincible`, next to the game's
    own `m_bCanBeDamaged`, which the game sets and clears itself — an arrest —, untouched); his health is kept at its
    maximum (`CPlayerInfo::m_nMaxHealth`: 100 at a story's start, 150 or 200 with its rewards, 200 in the free mode and
    the shared world) and his fire put out once a frame (`GodModeProcess`, before the world moves), against what the
    game sets directly (`m_fHealth = 0` before a `SetDie`). Being knocked down by a blast or a shot, thrown off a bike,
    arrested are the game's as before (no damage in them). Tommy cannot swim: a second in deep water, he is put on the
    nearest dry land (`CPed::PlacePedOnDryLand`, the game's way out of a boat, within 5 m), else on the nearest pavement
    — in a car sinking, the car and he on the nearest road — (a path node 2 m at least above any water there and none
    within 8 m around it: not a slipway nor a quay's edge, where a car rolls back into the water; failing such a node,
    the nearest one above the water);
  - the vehicle he sits in (driver or passenger; not a remote-controlled toy, which blows up as the game wants) takes no
    damage: `CVehicle::InflictDamage` (weapons, blasts, flames), the collisions' `VehicleDamage` (cars, bikes; a
    boat's collision damage), `BlowUpCar`, `BurstTyre` and a fire started on it (`CFireManager::StartFire`) are refused
    as the Rhino's bullets and explosions are (`bBulletProof`, `bExplosionProof` in `CAutomobile`'s constructor) — but
    without setting any of the vehicle's own flags, which scripts set, the busted state clears for every vehicle and a
    save keeps —; its health never falls below what it had when he got in (or when the code was typed), nor under
    250 — a car's engine burns under it and blows up five seconds later —, its fire out. Its panels, doors, lights and
    tyres stay as they were. The vehicle he leaves is an ordinary one again.
  Counted as a cheat in a story game (as GARAGE: `CStats::CheatedCount`, `CPad::bHasPlayerCheated`). Not saved: a
  game started or loaded — a new game, a load, the free mode's Continue, a mission's retry, the shared world's join —
  starts without it (`GodModeReset` in `StartingGame`). In the shared world it is an administrator's, as every cheat
  of the help's list (the cheats' gate, docs/mmo.md); the others' shots, blasts and cars hurt a player through his own
  engine (the shooter's engine tells the victim's, which applies it with the game's own functions: the same refusal).
  Test command `godhurt bullet [damage]|explosion|fire|fall [height]|drown|tyres|blowup|burn|left|calm` (the game's
  damage of that kind to the player — and his vehicle —; `left`: to the vehicle he left last; `calm`: the fires and
  blasts around put out), state key `godmode` ({ on,
  refused, hurts (the godhurt commands run), rescues, lastRescue, cheated, health, maxHealth, armour, dead, pedState, onFire, inWater, drowning, pos,
  vehicle and left: { model, health, wrecked, onFire, burst, doors, panels, lights, engine, inWater } }). Checked by
  `tools/re3/mmo-check.mjs --scenario godmode --admins` (two players at 480 × 300): GODMODE typed by A, on; B's two
  hits of 80 applied by A's engine, no damage; on foot the game's bullet, a car's blast a metre away, a fire at his
  feet and on him, a 12 m fall: refused, 200 of 200, alive; thrown in deep water: on dry land a second later; in a car
  (the Landstalker): a bullet, a blast, flames, its four tyres, a burning engine (its health set to 200: back at once),
  `BlowUpCar`, a 12 m fall and B's M4 shots — the car at 1,000, no panel, door, light or tyre damaged —; sunk in deep
  water: the car and A on the nearest road, intact; the car left: shot, damaged; typed again: off, A hurt by his game,
  then by B's hit. 2026-11-30, the server's load 5 to 30 — the pages at 0.1 to 2 frames a second, 16 to 28 minutes a
  run —, over `-plus-r15`'s patches with the two: 23/25 in 1,494 s (the last code), the two failures time limits at
  0.1 frame a second — the 12 m fall's refusal, which comes as he lands, awaited 30 s (now as long as the fall, 300
  s), and the drowning's rescue a second of the game's time later (still in the water, drowning, 200 of 200 when
  read) —, which the run before passed (21/25 with the rescue's first node choice: the car fished out onto a slipway's
  node, back in the water, and A's F to leave the car never taken at 0.1 frame a second, which the next two checks
  need); over `-plus-r14`'s: 24/25 (the fall's limit). Each step waits for its command to have run (`hurts`).
- **teleport** (`src/extras/mmo/mmo_social.cpp`, `revc-orthros-teleport-map.patch` after the arsenal's, 2026-11-29),
  the 9 key in the free mode and the shared world (everyone's there; typed as a code or sent in the chat until
  2026-11-30; in the story the HUD's help box says where it is): the game's 17 save points
  (9 safe houses, 8 businesses, their names and districts the game's texts), over the game paused as the help's list is
  (not in the shared world). Two views, V or the "Vue : Carte | Liste" buttons at the top left (the garage's) switching
  them, the view kept for the session, the place selected carried from one to the other:
  - **the map** (the first, the owner's wish: "la vue principale soit la carte du jeu"): the pause menu's own map —
    its nine tiles, `MODELS/FRONTEN2.TXD` read into a dictionary of the map's own while it is shown (never the menu's),
    drawn by the menu's code (`CMenuManager::DrawMapTiles`, taken out of `PrintMap`), the player's blinking "Vous êtes
    ici" arrow (`CRadar::DrawYouAreHereSprite`) —, the whole map between the title's and the footer's lines, a marker
    on each place: the radar's sprite of a safe house (`radar_save`, the game's legend "Planque") or of a property
    (`property`, "Propriété") on its shadow, a legend at the bottom left (Planques, Commerces). The one under the mouse
    — or chosen with Tab / Shift+Tab in the list's order, or the arrows towards the nearest that way — is drawn larger,
    its name and district beside it (the "You are here" font, the menu legend's box); a click on it, or Enter,
    teleports there. The wheel zooms towards the mouse (Page Up/Down towards the middle), the menu's own zoom
    (`CMenuManager::ZoomMap`, its `ZOOM` macro made a function; 1.1 twice a notch, no further out than the whole map),
    the left button held on the map drags it (`ClampMapCentre`: as far as the menu lets its map go); a place chosen with
    the keys outside the middle part brings the map to it. The module is `src/extras/orthros_map.cpp` (`Map::Spec`:
    markers, labels, legend; `Map::View`: its place and selection), called from the list as the grids of cards are.
  - **the list**: the help's columns as before (safe houses, businesses; the arrows and Enter, a click), drawn by the list
    machinery for a list that draws itself (`OrthrosExtras::DrawRows`, `RowsKey`, `RowsClick`: the help's own code).
  Refusals as before (`MayTeleport`: wasted or busted, getting in or out of a vehicle, the game holding the player,
  another's vehicle); Esc or Backspace closes it. Checked by `tools/re3/mmo-check.mjs --scenario freeteleport` (one
  page, the free mode, 1280×720): the map over the paused game with its 17 markers and tiles, the mouse over the third
  one selecting it, two notches of the wheel zooming there, the map dragged, its click teleporting there; opened again,
  Tab, V (the list on that row), Down and Enter teleporting to the next; opened again on the list (the view kept), Esc.
  2026-11-29: 12/12 in 220 s, the game's start and its fade included (photographs:
  `data/proof/vice-city-teleport-map-2026-11-29/`).
- **The speedometer** (`src/extras/orthros_speedometer.h/.cpp`, `revc-orthros-speedometer.patch` after plus-r14's,
  2026-11-30, asked by the owner: "un compteur qui affiche la vitesse en cours … comme si c'était natif"): in a vehicle —
  at its wheel or a passenger; cars, motorbikes, boats and aircraft alike, never a remote-controlled toy (nor a train,
  which Vice City has none of) — the HUD shows its speed at the bottom right, under the vehicle's name and
  right-aligned with it (and the zone's), as the game draws its own: the figure in the money's and the clock's font
  (fixed-width digits: it does not shift as it changes), the clock's blue and their black shadow; its unit beside it in
  the standard font at the ammunition's size, km/h in French and mph otherwise (one rule and one module for the
  garage's top speeds and the meter: `SpeedKmh`, `SpeedInUnit`, `SpeedUnit`, `SpeedText`), boats and aircraft included — not knots: the garage's cards give their top speeds in km/h or mph and the meter reads
  the same, as the game counts its own distances in km or miles —; under both a bar in the style of the missions'
  counters (black shadow, dark blue ground, the speed's share in blue), full at the vehicle's top speed (its handling's
  `fMaxVelocity`, the garage's figure; a vehicle may go faster — a boat's, the Squalo's 66 km/h, is well under what it
  reaches —: the bar is then full). The speed is the vehicle's own (its move speed x 50 x 3.6), followed over 0.15 s of the game's time and its
  figure changed when the speed is three quarters of a unit away from it (no figure dancing), 0 under 1 km/h; the
  meter fades in and out with the vehicle (0.4 s). Its place: the subtitles' second line ends ~65 units above the
  bottom (the HUD's 448), the meter is under it, its bar level with the radar's disc, where only WASTED/BUSTED shows
  (the meter hidden meanwhile); the vehicle's name above it fades as the game's does. Hidden with the HUD — drawn from
  `CHud::Draw`: cutscenes, menus and the pause menu's map, the screen faded out, a script's HUD off, the Display page's
  "HUD" off — and under an Orthros list (the help, the garage, the inventory…). Its own entry in the Display page,
  "Speedometer" / "Compteur de vitesse" (`ORT_SPD`; a `CCFOSelect` on, by default, kept in `reVC.ini` as
  `[Display] Speedometer`, back on with the page's "Restore defaults"). The HUD is each page's own: story, free mode and
  the shared world alike. (The standard font's '/' is drawn at the left of a cell three times as wide as it: "km/h"'s
  last letter is brought back to it.) The checks' state (`?mmotest`) has its key, `speedometer`;
  `tools/re3/mmo-check.mjs --scenario speedometer --admins <test server's admins.json> --lang en,fr --width 640
  --height 360` (a language per player: A's page in English, B's in French) checks it: none on foot, 0 at a stop in
  each page's unit; its entry in B's Display page (found by the names the engine publishes with its key: the menu's
  page and selected entry) switches it off — none in the car — and on again; each car launched along Ocean Drive in turn
  (`ram`, then held at full throttle) with its figure following its speed (within 8 %), gone out of the car; the page at
  work photographed at 1280 x 720 (the other one's engine frozen meanwhile, its tab hidden: the test machine draws one
  page at a time faster); then A in a Squalo of its own (made on the road, taken out to sea by `tp`, which moves the
  player's vehicle), launched toward B's and at full throttle: its figure follows it. 2026-11-30, on plus-r13 with the
  patch: 12/12 in 413 s (the speedometer's own checks 83 s, the rest the two players' join on a loaded machine); on
  plus-r14 with the patch (the shared speeds), `--scenario vehicles,speedometer`: 18/18 in 256 s (the garage's 118 s,
  the speedometer's 103 s with the boat's 24 s; photographs: `data/proof/vice-city-speedometer-2026-11-30/`).
- **Movements on foot** (`src/extras/orthros_move.cpp`, `revc-orthros-vext-move.patch`, 2026-11-30, D142, the owner:
  "reprends tous les ajouts de Vice Extended"): Vice Extended's crouch, climbs and sprints with a weapon, in the story,
  the free mode and the shared world, on the game's own keys — no new key: Orthros' 0, 1, 2, 3, 9 and Tab, the
  game's Action on E and the enter key F stay as they are; C, Space, Shift, the right mouse button and the walk keys
  are at the same places on an AZERTY and a QWERTY keyboard. Always on: none of Vice Extended's `features.ini`
  switches (its `EnableClimbing`, `EnableSwimming`), nothing to set.
  - **The crouch** (C, the game's `PED_DUCK`): Vice Extended's stance — its `Crouch_Idle` plays in the place of the
    game's own crouch (`ANIM_STD_DUCK_WEAPON`, a partial animation, looping) for every ped: the player, the police and
    the gangs crouching to shoot —; the walk keys walk crouched (`Crouch_Forward`, turning to the way as on foot;
    backward while aiming: `Crouch_Backward`), the follow camera lowered with him (0.6 m still, 0.3 m walking, 0.4 m
    aiming, eased: in `CCam::Process_FollowPedWithMouse`, as Vice Extended); aiming (the right mouse button, the game's
    target key) and a side key: a roll aside (`Crouch_Roll_L`, `Crouch_Roll_R`, the ped state `PED_ROLL`), crouched
    again after it — the keys held on, the rolls follow one another, as in Vice Extended. He stands up with C, the jump
    key (no jump then; either pressed during a roll stands him up at its end: `revc-orthros-vext-move-fixes.patch`), the
    sprint key, a fight with his fists or a throw; never crouched with a heavy weapon or the chainsaw. The game's 60 s crouch timer is pushed back while the
    player crouches: he stays down until he stands up. The game's peds crouching walk crouched too (Vice Extended's "AI
    crouch").
  - **The climbs** (the jump key in front of it): a wall, a ledge or a low roof whose top is at most 2.25 m over the
    ped's centre less 0.25 m (about 3 m over the ground), flat, with room to stand, is climbed onto (`CLIMB_Stand`, then
    `CLIMB_Stand_finish`); higher than 1.5 m, he jumps up to its edge (`CLIMB_jump`) and hangs from it (`CLIMB_idle`)
    until the jump key pulls him up (`CLIMB_Pull`), F lets go; a fence (nothing to stand on behind its top) is vaulted
    (`CLIMB_jump_B`). The look is Vice Extended's (`CanPedClimbingThis`: lines and spheres in front, above, on the top;
    the weapons' and the beach ball's models not climbed, nor a vehicle; not inside an interior), started when the jump
    launches or found in the air while rising (the game's "hit the wall" kept for what is too high to climb). While
    climbing he is moved by the climb (no gravity, no collision response: `CPed::ProcessEntityCollision` none), in the
    state `PED_CLIMBING`. The game's peds climb what they jump at: they jump at an obstacle in their way when the line
    2.85 m over their centre is clear (`CPed::CanPedJumpThis`, the game's own test raised), at most once in 2 s, and pull
    themselves up at once from hanging. A copy of the shared world (another client's ped or player) never climbs on its
    own.
  - **The sprints with a weapon**: Vice Extended's `sprint_armed` (two-handed guns), `sprint_rocket` (the rocket
    launcher), `sprint_csaw` (the chainsaw) and the player's own `SPRINT_civi` for the bat take the sprint's place in
    the game's weapons' groups (the game ran there); its play speeds as Vice Extended's: the sprint at 0.85 with a
    shotgun, a rifle or a sniper rifle, 0.75 with the M60 or the rocket launcher, the run at 0.75 with the chainsaw, the
    minigun or the flamethrower (`RunSpeed`, `SprintSpeed`). The player's gang members walk their own walk, not his.
  - **The animations** are Vice Extended's, as they are, taken by name from its 2.6 release's `anim/ped.ifp` (its
    additions: `CLIMB_*`, `Crouch_*`, `Swim_*`, `sprint_*`) into Orthros' own file `anim/orthros_move.ifp` (block
    `orthros_move`, made by `tools/re3/anims/move.py`), beside the game's `ped.ifp`, never in its place; Orthros' own
    swims under water are there too. One animation group (`ASSOCGRP_ORTHROS_MOVE`, 23 animations loaded after `ped.ifp`:
    `NUMANIMATIONS` is 500 instead of 450, the game's 410 and a cutscene's on top); the crouch's stance and the sprints
    replace the game's in its groups at their making (`MoveAnimGroups`: an association made again from another
    hierarchy, its id, group and flags kept), so the game's code and the shared world's copies play them as the game's
    own. A game folder without the file has none of these moves (the game's own then).
  - The game's files call it once each, under `ORTHROS_EXTRAS`: `CAnimManager::LoadAnimFiles`, `CPed::ProcessControl`
    (after the buoyancy: the climbs' steps), `CPed::SetJump`, `CPed::FinishLaunchCB`, `CPed::InTheAir`,
    `CPed::PedLandCB`, `CPed::ProcessEntityCollision`, `CPed::CanPedJumpThis`, `CPed::SetMoveAnim`, `CPed::SetDuck`,
    `CPed::Duck`, `CPed::ClearDuck`, `CPlayerPed::SetRealMoveAnim` (the crouch's animations; the run's and the sprint's
    speeds), `CPlayerPed::ProcessPlayerWeapon` (no crouch with a
    heavy weapon), the jump key of `PlayerControlZelda` and `PlayerControl1stPersonRunAround` (crouched: he stands up),
    `CCam::Process_FollowPedWithMouse`.
  - Checks: `tools/re3/mmo-check.mjs --scenario freemove` (alone, the free mode: the crouch, its walk, a roll, standing
    up, a low and a high climb and a fence found by `climbfind` and climbed, a pedestrian of the game's climbing the
    low one) and `--scenario move` (two players, `--admins`: B sees A's copy crouch, walk crouched and climb where A
    is); `--scenario freelook` films them from the side (clips of the game's own frames). Its test commands and the
    `move` state: docs/mmo.md, "Test hooks". 2026-11-30, the patch over `-plus-r18`'s (a scratch build): `freemove`
    15/15 in 254 s, `freeswim` 14/14 in 166 s, `move,swim` 17/17 in 90 s (written over `-plus-r16`'s: 15/15, 14/14,
    17/17 in 238, 156 and 315 s). Not seen on a real GPU nor at 60 frames a second (SwiftShader here: 0.4 to 5 frames
    a second): the feel of the moves is to judge by the owner. Photographs and clips:
    `data/proof/vice-city-vext-move-2026-11-30/`.
- **Swimming** (`src/extras/orthros_swim.cpp`, the same patch, 2026-11-30, the owner's wish: "J'aimerais pouvoir nager,
  ça me saoule de mourir dès que je vais dans l'eau"), in the story, the free mode and the shared world: the player no
  longer drowns, he swims (the game's other peds keep its rules: they drown). Orthros' own swim (the `swim` branch's
  work, paused then taken up) with Vice Extended's animations at the surface: Vice Extended's own swim only floats at
  the surface (no diving, no air, a climb out only onto what its land climb takes, a boat with the jump key), Orthros'
  does all of it and the shared world's copies; Vice Extended's strokes at the surface, filmed side by side with
  Orthros' keyframed ones (`mmo-check --scenario freelook`, 2026-11-30), looked better: natural, weighted, the head
  out as it should be — Orthros' own surface strokes are left out of the file (`tools/re3/anims/swim_anims.py` still
  makes them).
  - **In**: falling or jumping into water whose bottom is more than 1.25 m down, or walking in until it is 1.39 m deep
    (over the chest); a fall's plunge braked by the water, then up to the surface (a splash). While he swims the game's
    buoyancy and drowning (`CPed::ProcessBuoyancy`) are the swim's (`SwimBuoyancy`, called first), with the water's
    level wherever deep (the game's own lookup ignored a surface more than 3 m over the ped: the player put on the sea's
    bottom drowned there) unless something stands between (a tunnel). A vehicle sinking with him in it (a car, a bike,
    a capsized boat: the game's `bIsDrowning`, which hurt its occupants to death and refused the exit key) puts him out
    at the surface beside it, swimming; the exit key in a vehicle floating in the water as well. GODMODE's way out of
    the water (a drowning player put on dry land) no longer happens on foot: a swimmer is not drowning.
  - **At the surface**: his centre held 0.41 m under the water's level (Vice Extended's: the head out), its waves
    included, by a damped spring of the swim's own (the game's gravity left out); the walk keys or the stick move him
    as on foot, relative to the camera (turning to the way, 150° a second): the breaststroke (`Swim_Breast`) at 4.05
    m/s, the crawl (`Swim_Crawl`) with the sprint key at 7.8 m/s — three times the first ones, 1.35 and 2.6 (the owner,
    2026-12-01: "Accélère drastiquement la nage, beaucoup trop lent, fais x3", `revc-orthros-jetpack-aim-swim.patch`) —,
    with the sprint's stamina (`UseSprintEnergy`: the 100 % game's infinite sprint and the shared world's too), each
    stroke played at the speed it swims (their own translation, 2.3 and 2.8 m/s, taken out: `ASSOC_HAS_TRANSLATION`; up
    to 1.76 and 2.8 times their own pace); still, he treads water (`Swim_Tread`). No weapon:
    out of his hand while he swims (one taken meanwhile, the inventory's, too), no attack, no aim; back in his hand out
    of the water.
  - **Under water** (Orthros' own: Vice Extended has none): the crouch key (C) dives where the bottom is at least 2.2 m
    down — a duck dive, head first, the legs out of the water —; there the walk keys swim on (4.5 m/s, 6.9 with the
    sprint key), the crouch key held goes down (4.2 m/s), the jump key held up (5.1 m/s) — three times the first ones too
    —, let go he rises slowly (0.5 m/s), the body pitched head down or up as he goes (three strokes blended, played as
    fast as he swims). 30 s of air: a bar under the wanted
    stars while it is not full (red under a quarter); out of air he rises by himself and loses 6 health a second
    (`WEAPONTYPE_DROWNING`); at the surface it fills again in 3 s. The camera stays over the surface: he is seen through
    the water (the game draws neither the surface's underside nor any fog).
  - **Out**: where the bottom comes within 1.25 m of the surface (a beach, a bank) he stands up and walks on; an edge
    in front — a quay, a pontoon —, its top flat, at most 1.85 m over the water, room to stand on it, is climbed by
    pushing forward against it a quarter of a second or with the jump key: the hands planted on its edge, he pulls up,
    presses, puts a knee on it and stands (Orthros' own two climbs out of the water, the high one, 2 s, over 0.68 m, the
    low one, 1.5 s); a boat within 6 m is boarded with the enter key, the game's own boarding (`SetEnterCar`, as from a
    quay) at once — the swim looks for it itself: the game's own search wants a vehicle's centre within 2 m of the
    player's height, and a boat's is higher over a swimmer —; a car is never sought from the water (a car sunk under
    him). The jump key in front of a boat climbs onto its deck (Vice Extended's way). The crawl throws water up in front
    of him (Vice Extended's spray).
  - **The camera** kept 0.45 m over the water while he swims; the game's "fallen into water" camera not used for a
    swimmer. His own splashes (a fall, a vehicle left) do not wet the screen.
  - **The animations**: at the surface Vice Extended's (`Swim_Tread`, `Swim_Breast`, `Swim_Crawl`), under the water and
    out of it Orthros' own (`OSWIM_under`, `OSWIM_underdown`, `OSWIM_underup`, `OSWIM_dive`, `OSWIM_climb`,
    `OSWIM_climblow`: keyframes made on the game's ped skeleton by `tools/re3/anims/` — `swim_anims.py`, `rig.py`,
    `ifp.py`), all in `anim/orthros_move.ifp` (above).
  - The game's files call it once each, under `ORTHROS_EXTRAS`: `CPed::ProcessBuoyancy` (first), `CPed::CheckIfInTheAir`,
    `CPlayerPed::ProcessControl` (after the driving state's return: the swim's controls instead of the walk's and the
    weapons'), `CCam::IsTargetInWater` and `CCam::Process`, `CAutomobile`, `CBike` and `CBoat` drowning their occupant,
    `CPlayerInfo::Process` (the exit key in the water), main.cpp's 2D stuff (the breath's bar).
  - Checks: `tools/re3/mmo-check.mjs --scenario freeswim` (alone, the free mode: in from 14 m up, the breaststroke, the
    crawl, a dive and back up, a beach, a quay climbed, a car driven into the sea, a boat boarded from the water) and
    `--scenario swim` (two players, `--admins`: each sees the other's swim); its test commands and the `swim` state:
    docs/mmo.md, "Test hooks".
- **The parachute** (`src/extras/orthros_parachute.cpp`, `revc-orthros-parachute.patch`, 2026-12-01, the owner:
  "Parachute vas-y : quand on saute d'un avion ou de très haut, que ça nous mette en parachute."), as San Andreas has
  it, in the story, the free mode and the shared world; the local player only (the game's peds keep its rules).
  - **Given**: out of an aircraft in flight — a helicopter, a plane: the game's exit key, which refused any but a
    hover's (`CVehicle::CanPedJumpOutCar`: out whatever its speed once it is 10 m or more over what is under it) — with
    10 m of air under him, or falling with 18 m under him (a tower's roof, a cliff, out of a vehicle's jump): the pack on
    his back, his weapon out of his hand. The heights are measured straight down each frame to the ground (buildings,
    objects, vehicles) or the water's surface, the higher; nothing found under him (a teleport's first frames, the
    ground's collision not loaded yet) is not a jump. Why these: 18 m is more than the city's low roofs (three storeys,
    10-12 m: a fall from there stays the game's, its damage too), and far less than the Hyman Condo's tower (its roof
    79 m over the sea, 68 m over the street on its north side); 10 m out of an aircraft: a helicopter hovering over a
    roof; the canopy opens by itself at **35 m**: from 42 m/s it takes some 25 m to slow him to its own 5 m/s (a fall
    that starts under 35 m opens at once).
  - **Free fall**: belly down, arms and legs spread, 42 m/s at most (14 m/s² until then), drifting forward at 4 m/s;
    the walk keys by their places: left and right turn him (90° a second, the body banked), forward dives him head
    first (18 m/s forward, 60 down), back flattens him (1 m/s forward, 34 down).
  - **Opening**: the game's Fire control — the mouse's left button by default, a pad's fire button: San Andreas' own
    —, or by itself at 35 m if he has not: San Andreas' `PARA_open`, the canopy unfolding from the pack in 1.1 s.
  - **Under the canopy**: 5 m/s down, 8 forward; left and right steer it (57° a second, the canopy banked up to 18°,
    San Andreas' `PARA_steerL`, `PARA_steerR`), back brakes (2.8 down, 2.5 forward, `PARA_decel`), forward goes faster
    and lower (7.5, 12).
  - **Landing**: on the ground San Andreas' `PARA_Land`, the canopy collapsing behind him in 0.9 s and gone with the
    pack, his controls back after 0.8 s (or at its end), his weapon back in hand; at 5-6 m/s the game's fall damage
    (from 12.5 m/s down) never comes. On water the canopy is let go a metre over it and the swim's takes over
    (`orthros_swim.cpp`). On the ground before it opened: the game's own landing, its damage.
  - **Models and animations**: San Andreas' canopy and pack, the mods' objects `paraopen` and `parapack` at 7200 and
    7201 (`tools/re3/mods/parachute.json`, "Mods of Orthros' Edition"; `MODELINFOSIZE` 8000), drawn with the ped
    (`CPed::Render`, after its weapon): the pack on the chest's bone, the canopy over the shoulders along his heading,
    unfolding, banked by his steering animations and pitched by his brake's (the same for a shared world's copy). They
    are read at the start from their model file (`MODELFILE`), in no CD image: `CStreaming::RemoveAllUnusedModels`
    (`CStreaming::ReInit`, each game started or loaded) removed every loaded model past the game's own with no reference,
    whatever its flags — only Vice Extended's tuning parts' numbers were spared, by name —, the objects' atomics gone
    for good: it spares any model in no CD image now (`Streaming.cpp`, `ORTHROS_EXTRAS`). The animations: `gamefiles/anim/orthros_para.ifp` (block `orthros_para`, group
    `ASSOCGRP_ORTHROS_PARA`, `tools/re3/anims/para.py`): San Andreas' six (`PARA_open`, `PARA_float`, `PARA_steerL`,
    `PARA_steerR`, `PARA_decel`, `PARA_Land`) as ZAZ made them Vice City's in his "ViceCity PARACHUTE" (ModDB, 2026:
    `data/installers/vice-city-mods/moddb-vicecity-parachute/`, its CLEO script, ASI and model not used), and Orthros'
    own free fall — San Andreas' `FALL_SkyDive*` are in no file at hand — made on the game's ped skeleton (`rig.py`):
    `OPARA_skydive`, `_L`, `_R` (banked), `_accel` (head first).
  - **The shared world**: his state's flags (`PF_PARA_PACK`, `PF_PARA_OPEN`, `mmo_players.cpp`) and his animations
    (their group, as every animation's) give every other player's copy of him the pack, the canopy — unfolding,
    banked — and its collapse; damage stays the game's.
  - The game's files call it under `ORTHROS_EXTRAS`: `CPlayerPed::ProcessControl` after the swim's
    (`ParaPlayerControl`: the parachute's controls instead of the walk's and the weapons'), `CPed::InTheAir` and
    `SetInTheAir` (`ParaHoldsFall`: no fall animation of the game's), `CPed::SetLanding` (`ParaLanding`), `CPed::Render`
    (`ParaRender`), `CVehicle::CanPedJumpOutCar` (`ParaCanJumpOut`), `CAnimManager::LoadAnimFiles` (`ParaLoadAnims`).
  - Checks: `tools/re3/mmo-check.mjs --scenario freepara` (alone, the free mode: out of a helicopter 90 m over the sea
    by the exit key, the canopy opened by hand, steered left, braked, landed in the sea, swimming; off the Hyman
    Condo's tower — its highest roof found by `paratop` near the condo's door, its edge by `paraedge`, a step past it,
    `paraleap`: a railing runs round it —, no key: opened by itself, landed; unhurt both times; `MMO_PARA_PARTS=tower`
    the tower's alone) and `--scenario parachute` (two players, `--admins`: B sees A fall with the pack, under the
    canopy, land); its test commands and the `para` state: docs/mmo.md, "Test hooks".
- **The jetpack** (`src/extras/orthros_jetpack.cpp`, `revc-orthros-jetpack.patch`, 2026-12-01, the owner: "OK pour le
  jetpack"), as San Andreas has it, in the story, the free mode and the shared world; the local player wears it, a shared
  world's copies of the others show it.
  - **Given**: the arsenal's card "Jetpack" (3; its "Other" tab, San Andreas' badge, its picture its model seen from
    behind; green while worn; given as a weapon is there, not a cheat), or the code `ROCKETMAN` (HELP's "Other" group;
    a cheat as the game counts them; in a shared world an administrator's only, as every code — mmo_social's gate). Put
    on at once (or once its model is in), on the ground or in the air (a fall caught: braked from there). Neither the
    garage (it lists vehicles one drives, and the jetpack is worn) nor the inventory (its cards are the weapons in hand,
    each taken in hand or dropped; the jetpack is never in hand, and its own key takes it off) shows it.
  - **Flying**, the game's controls by their places (ZQSD on an AZERTY): up with the jump key (Space) or the sprint key
    (Shift), down with Ctrl (either: Ctrl, the fire's keyboard key on foot, is the descent here; the fire button stays the
    mouse's left one) or the crouch key; forward and back with the walk keys (13 m/s ahead, 5 back, 6 up, 6.5 down; the
    speeds reached in about a second); left and right a step aside, 8 m/s along his right or left, leaning that way (the
    owner, 2026-12-01: "Il faudrait que A et D tournent pas, plutôt décalent horizontalement"; they turned him at first,
    110° a second); the camera free at the mouse, and moving, aiming or firing he turns to where it looks (185° a second,
    515° aiming), as on foot with Vice Extended's camera. Nothing pressed: he hovers
    where he is. On the ground he stands on it, its flames out (the up key lifts him); the world's walls and roofs stop
    him as the game's collisions do; no climbing past 300 m.
  - **Every weapon** in flight, aimed and fired as on foot (the owner, 2026-12-01: "Activer toutes les armes en jetpack,
    sur le même fonctionnement que le mod qu'on a, donc clic droit maintenu pour viser et clic gauche tirer"): the
    game's own `CPlayerPed::ProcessPlayerWeapon` — Vice Extended's free aim (`FIRING_AND_AIMING`): the right button held
    aims, its reticle, a rifle's closer view, a sniper's sight; the left one fires; a throw throws — called in flight
    after the flight's own controls, its aiming and firing poses (the game's partial animations: the upper body) over
    the flight's pose, which no longer fades them out; the rocket launcher on his shoulder — the game's own stance with
    it on foot (`IDLE_ROCKET`), its arms only: an association of the jetpack's group made of it at run time, its other
    bones left to the flight's pose, the game's fists' partial animations its group gives silenced meanwhile; a copy in
    the shared world makes the same. The shot itself is fired by the jetpack (`CPed::Attack` fires at its fire
    animation's frame, which never comes in flight): from the weapon's muzzle where the camera aims, at the weapon's
    rate (its timer, as the game's player's shots), `CWeapon::Fire`'s ammunition, reload, projectiles and effects; a
    thrown weapon (grenades, tear gas, Molotovs, remote grenades) when the left button is let go, as far as it was held
    (the game's own count, as on foot). Ctrl stays the descent, aiming too (one of the fire action's keys — Vice
    Extended's fire button —: hidden from it while Ctrl is held without the mouse's left button), the crouch key never
    crouches. A rocket fired pushes him back 3 m/s along the aim (its recoil). Switched as on foot; every weapon shown in
    hand (the first jetpack showed the one-handed ones only, held out by three poses of its own — `OJET_gun`, `_up`,
    `_down`, unused since).
  - **Taken off** with the exit key (F, Enter by default): on the ground it is laid 1.7 m behind him — out of a pickup's
    reach — as a pickup of the game's (`PICKUP_ONCE`, the shared world's too: `OrthrosMmo::PickupCreated`), walked over:
    put on again (`CPickups::GivePlayerGoodiesWithPickUpMI`); in the air it is let go and he falls — the game's fall, its
    damage (GODMODE's rules unchanged; from some 20 m, 19 m/s, on sand half) —, and from 18 m over the ground the
    parachute takes him ("The parachute" above: it is never given while the jetpack is worn, and ends if it is put on);
    no vehicle is entered with it on (the game's vehicle search undone that frame).
  - **Water**: it does not light there — the swim's (`orthros_swim.cpp`) takes over, the jetpack on his back, its flames
    out; out of the water (a beach, a quay climbed) it works again. In a vehicle it stays on, not drawn, flying again
    once out (a script's warp); dying or arrested, gone.
  - **Not saved** (as GODMODE): a game loaded or started has none, the save files' format unchanged — the existing saves
    load as they did. A jetpack laid on the ground is a pickup of the game's, which its save keeps (its model the mods'
    7600).
  - **Model, animations, effects**: San Andreas' jetpack (the mods' object `jetpack`, 7600, "Mods of Orthros' Edition"
    below), drawn with the ped (`CPed::Render`) on the chest's bone, its face against his back; Orthros' own poses of San
    Andreas' rider (`gamefiles/anim/orthros_jetpack.ifp`, block `orthros_jetpack`, group `ASSOCGRP_ORTHROS_JETPACK`,
    `tools/re3/anims/jetpack.py` on the game's ped skeleton — San Andreas' are in no file at hand, its jetpack swinging
    the legs in code): `OJET_hover`, `OJET_stand`, `OJET_fwd`, `OJET_back`, `OJET_left`, `OJET_right` blended by his
    speed along his heading and his turn, `OJET_gun`, `_up`, `_down` (the right arm alone) — his left hand on its stick;
    its flames the game's fireballs from its two nozzles with their smoke (longer at full thrust), the ground's dust under
    him; its sound the airport's airliners' engine roar and turbine whine, higher and softer
    (`cAudioManager::ProcessOrthrosJetpack`, the game's sound files as they are), its pitch and loudness its thrust.
  - **The shared world**: his state's flags (`PF_JETPACK`, `PF_JETPACK_LIT`, `mmo_players.cpp`, sent at once when they
    change) give every other player's copy of him the jetpack, its flames and its sound; his animations their pose (their
    group, as every animation's); its flight the copies' own interpolation (100 ms behind, as every player's). A fall
    after it came off hurts as any fall.
  - The game's files call it under `ORTHROS_EXTRAS`: `CPlayerPed::ProcessControl` after the swim's and the parachute's
    (`JetpackPlayerControl`),
    `CPed::CheckIfInTheAir` (`Jetpacking`: its flight is no fall), `CPed::Render` (`JetpackRender`), `CPickups::
    GivePlayerGoodiesWithPickUpMI` (`JetpackPickedUp`), the cheats' reader (`JetpackCheat`), `cAudioManager::ProcessPed`,
    `CAnimManager::LoadAnimFiles` (`JetpackLoadAnims`), the arsenal's grid (`orthros_arsenal.cpp`: an item past the weapons'
    types), the shared world's players (`JetpackDrawState`, `JetpackMirror`), the parachute (`Jetpacking`).
  - Checks: `tools/re3/mmo-check.mjs --scenario freejetpack` (alone, the free mode) and `--scenario jetpack` (two players,
    `--admins`); its test commands and the `jetpack` state: docs/mmo.md, "Test hooks".
- **Vice Extended** (D142; `revc-orthros-vext-other.patch`, 2026-11-30): the reVC mod of Cowboy69
  (`github.com/x87/gta-extended-2025`; AltronMaxX's port to reVC, `github.com/AltronMaxX/reVC`), its additions other than
  the movements on foot (Orthros' movements port has those: `orthros_move.cpp`), in its own code — credited in the
  release's `notices/ViceExtended-aiming.md` —; story, free mode and shared world alike:
  - **free aim with any gun**: the right mouse button (the game's target button) held aims every gun over the shoulder
    — pistols, submachine guns, shotguns, rifles, the M60, the minigun, the flamethrower, the rocket launcher (Vice
    Extended's `RocketLauncherThirdPersonAiming`, on) —, the crosshair where the shot goes, no lock-on (the sniper
    rifles and the camera keep their scope); **walking and running while aiming** (its `GunMove_*` / `Gun_stand`
    animations, the camera eased over the right shoulder, the vertical look 44° up and 65° down), a recoil on each shot
    (`RecoilWhenFiring`, on); peds react to a gun aimed at them;
  - **the first person**: V's fourth view on foot (after the game's three; in a vehicle too), its page in Options >
    Controls, "First person camera" ("Vue subjective": field of view, 90 by default; auto-centering in a vehicle, on;
    the drive-by aim relative to the vehicle, off; the "DOOM mode", off);
  - **the drive-by from any seat**: in a car, a boat or on a bike, with a handgun or a submachine gun, the right button
    aims out of the vehicle all around, the left fires; the radio and the handbrake untouched while aiming; Vice Extended's seated poses (`CAR_sit_DB`, `Drive_*_DB`,
    `DRIVE_BOAT_*_DB`, and on a bike its four bike kinds' `BIKE*_DB` poses);
  - **deaths in vehicles** (`EX_PED_ANIMS_IN_CAR`): the occupants' own death animations, dead drivers slumped on the horn,
    the dead scorched when the vehicle blows up;
  - **its controls and menus** (`IMPROVED_MENU_AND_INPUT`): Reload weapon on **R**, Walk on **Left Alt** (its own keys),
    the radar zoomed out while **M** is held (its T is the shared world's chat), all three in the controls' pages; the
    Mouse settings page's look and aim sensitivities (X and Y apart) and "Invert vertically"; the radio's next and
    previous stations; its gamepad pages are not built (no gamepad menu in the browser build). Keys read by their
    place, as the game's since `revc-orthros-key-positions.patch` ("The game's controls by the keys' places"): R and
    Left Alt the same keys on AZERTY and QWERTY, M's place an AZERTY's "," (named so in the controls' pages); none of
    Orthros' (0-1-2-3-9, Tab, E). A settings
    file keeps the game's actions only (its three keep their defaults: `LoadSettings`); `reVC.ini` saves them all;
  - **the GPS** (`EX_GPS`): in a car, the route to the marker put on the pause menu's map drawn on the radar and on the
    map (the game's car paths), its entry "GPS" in the Display page (on);
  - features.ini's other switches (`orthros_vext.cpp`, no file): the recoil, the rocket launcher's aim, the health's
    regeneration and the army's tanks firing on (the last two since `revc-orthros-vext-rest.patch`: "Vice Extended's
    police, cheats and collectibles" below), the rest off — a car on its roof still burns, the dive aside from a car
    still answers the jump key, no camera shake at speed (it moves the drive-by's aim); the game's cars' turn signals on
    their light coronas (`StandardCarsUseTurnSignals`, since `revc-orthros-vext-rest2.patch`); its menus' texts the
    game's files lack in English and French (`OrthrosVext::Text`).
  In the shared world nothing is new on the wire: the aim is the player's (`SetAimFlag`: PLAYER_STATE's aim flag, yaw and
  pitch), its animations mirrored as any (group and id: Vice Extended's are in the game's groups, `anim/orthros_vext.ifp`
  on every client), the hits the shooter's (`mmo_combat.cpp`), in first person and from a vehicle alike (docs/mmo.md).
  Not ported yet (each a later step): its tuning's window tint, paint shop and mod garages (its tuning itself: "Vice
  Extended's tuning" below), its new weapons, its photo mode, its pedestrians' variations and its clothes; not ported:
  its YCbCr correction (it lifts the blacks: "revc-orthros-vext-rest2.patch"), its mirror mode (its own librw's mirrored
  camera), its outer space (no way up there), its button icons beyond re3's, its Bryx lights (map objects lit by the
  lightning: not in its files), its newspapers (their textures are not in its files, its script unlocks them) and its
  missions' changes (its own `main.scm`, not used). Its police, cheats and collectibles: "Vice Extended's police,
  cheats and collectibles" below; its vehicles, lights, icons, distant lights and the story's autosave: "Vice Extended's
  vehicles, lights and icons" below.
  Checked 2026-11-30 (dev builds of this patch on a scratch server, headless SwiftShader at 0-4 frames a second, load
  13-38; `data/proof/vice-city-vext-other-2026-11-30/`): `mmo-check --scenario vext --admins` — the pistol aimed freely
  with the right button (no lock-on), its shot hurting B (applied by B); A's M4 aimed while walking (W: `GunMove_FWD`),
  B seeing A's copy aim and play it; V's fourth view the first person, its shot hurting B; A aiming out of a
  Landstalker's wheel with an Uzi (`CAR_sit_DB`), B seeing A's copy aim from its seat, the drive-by's shot hurting B
  (`MMO_VEXT_STEPS=driveby`: 11/11 in 61 s, B in front of the car: the free camera was off, `vextaim` turned nothing —
  `revc-orthros-vext-fixes.patch`, above); the GPS's route on A's radar. Alone, `--scenario freevext`: 8/8 in 104 s (the free mode, THUGSTOOLS'
  Ruger aimed while walking and moving, V to the first person and back). The game's `aim` scenario 13/13 (125 s) and
  `freekeys` 11/11 (80 s, French, an AZERTY's 1) pass on this build. The walk while aiming a heavy weapon and the
  drive-by's hit failed now and then on plus-r19: fixed by `revc-orthros-vext-fixes.patch` (above: the game's fire poses'
  root motion; the free camera, Vice Extended's, left off).
  Left Alt (the walk) in a browser on Windows: a lone Alt's release moves the focus to the browser's menu unless the page
  keeps its default; SDL keeps the release's but not the press's while the game takes text (`Emscripten_HandleKey`):
  the shared input module (`src/web/escape.js`, every game's page) keeps both, the event still the game's, not in a
  field of the page's own (AltGr is another key). Checked by `freevext` (the walk key read, the press and release's
  default kept).
- **Vice Extended's photo mode, pedestrians and pad icons** (D142, `revc-orthros-vext-rest3.patch`, 2026-12-01, the
  owner's wish: everything of Vice Extended that works with the game's own script):
  - **Its photo mode**: **P** (or the pause menu's "Photo mode" row) — the game paused, the HUD gone, a free camera:
    the mouse's left button held turns it, W A S D Q E move it (Shift faster, Ctrl slower), the right button held with
    W/S zooms and with A/D tilts; **T** takes the photo — downloaded by the browser, a PNG —, **H** hides the hints,
    **Tab** opens its menu (Q and E its tabs, W and S its rows, A and D their values): the camera (zoom, tilt, near
    plane), the character (shown or not, a skin of the dressing worn by a stand-in, an animation and its frame, a weapon,
    its muzzle flash, turned; moved with the mouse), the sky (the sun's angle, the hour, the weather), a light (its
    colours, moved with the mouse), the effects (colour filter, intensity, brightness, frames); **P** or Esc closes it.
    On a pad: its own buttons, shown with their icons. In a shared world the world goes on: the player stands still
    meanwhile (no sky or character tab there), and it closes if he is hurt.
  - **Pedestrians' colours**: many of the game's pedestrians in several colours of clothes (Vice Extended's 41 models
    not among the HD pedestrians, the cop included), the same on every screen of a shared world.
  - **Pad icons**: the d-pad, select and sticks drawn as icons in the help texts, its buttons named as its two pad
    layouts have them.
- **Vice Extended's vehicles, lights and icons** (D142, `revc-orthros-vext-rest2.patch`, 2026-11-30, the owner's wish:
  everything of Vice Extended that works with the game's own script), in the story, the free mode and the shared world:
  - **Its lights** on the vehicles whose models have its frames — its versions of the game's Police, Taxi, Admiral,
    Ambulance, Cheetah, VCPD Cheetah, Idaho, Patriot, Baggage, Angel, Freeway and PCJ-600, with its tuning's Banshee,
    Infernus, Sabres (the mods' vehicles image: tools/re3/mods/vext-vehicles.json) and its new vehicles: head, tail, brake
    and reversing lights lit with their "lightson" textures, broken by hits and shots; the steering wheel turning, the
    door windows gone with their door. **Turn signals**: the traffic's at its turns, the player's on **Z** (left), **X**
    (right) and **Y** (hazard lights) in a vehicle — the keys' places, in the controls' pages —, the game's own cars
    blinking their light coronas; in the shared world each copy shows its owner's.
  - **Its new vehicles**: Perennial II, Trashmaster II, Premier (cars) and Manchez (a dirt bike), in the traffic and the
    GARAGE (extension "Vice Extended") — its Streetfighter and Hellenbach are the mods' VCS and LCS ones already.
  - **The VCPD WinterGreen** (the mods' VCS police bike) a police bike: its rider a cop alone, red siren lights and a
    black antenna, the siren on the horn, a star for ramming it, patrolling with the police cars.
  - **Its other vehicle fixes**: more paintable parts a model may have, the steering kept when getting out, wheels torn
    off by a hard hit, the engine's smoke and fire where its models put them, its smaller particles.
  - **Its icons**: the help texts' keys drawn as key caps showing the letter of the player's own keyboard (a mouse for
    its buttons), the radio stations' logos in the audio menu and in a car when the station changes, **weapon sights**
    by the gun's kind (Display: "Weapon sight" — Complex by default, Simple: a dot, Default: the game's).
  - **Distant lights**: at night the buildings' and street lamps' lights seen from afar.
  - **The story's autosave**: after a mission passed, once the player is on foot and free, the game saved in its own
    row, "Autosave", of Load Game ("Partie sauvegardée automatiquement"); never in the free mode nor a shared world.
- **Vice Extended's police, cheats and collectibles** (D142, `revc-orthros-vext-rest.patch`, 2026-11-30, the owner's
  wish: everything of Vice Extended that works with the game's own script), in the story, the free mode and the shared
  world alike (each player's own police):
  - **The police see or not**: a cop sees the player when his head is in the cop's sight (in front of him, nothing
    between their heads; crouched or behind a high vehicle he is harder to see), within 150 m once wanted, after 0.35 s;
    unseen 0.5 s on foot (3 s in a vehicle) the player is hidden — the stars flash, the police radio stops calling his
    place, the cops go to the place he was last seen and search around it (into the water's edge, the SWAT throwing tear
    gas), the helicopters circle it, the police cars follow Vice Extended's 91 paths off the roads towards it, no
    roadblock is set —; unseen 25 s and 5 s a star, he is lost: the stars gone. More cops a star (5, 7, 10, 10 from two
    stars; the game's 3, 4, 6, 8), crimes seen from 70 m (the game's 14), a shot at one star near a cop two stars.
  - **The AI**: better aim for the cops and pedestrians, the army's M4 and the roadblocks' weapons by unit, headshots with
    any gun on the street's pedestrians, drivers fleeing shots and blasts, cops no longer bouncing about a car's door;
    the army's Rhinos firing at a six-star player.
  - **Fixes**: the doors open as one jumps or crawls out of a car, getting off a bike on the right while turning right,
    grenades, molotovs and rockets shot in flight explode, explosive objects go off when hit hard, the clothes kept
    after death or arrest, a pickup one pays for comes back after 5 s, the moon moves with the time, the cheats' vehicles
    beside the player, a phone call skipped with the vehicle's exit key, the health back up to half after 4.5 s out of
    a fight.
  - **Its cheats** in HELP's list (each "(Vice Extended)"): BIGSMOKE (tear gas), COWBOY69 (Python, 69 rounds, another
    look), IAMINVINCIBLE (invincible on foot), PHOTOGRAPHER (camera), RCROCKET (rockets steered by the camera), AEZAKMI
    (never wanted), AIRWAYS (cars hover, wheels flat), BIGHEADS (big heads) — the last four on/off. In a shared world an
    administrator's only, as all; AIRWAYS and BIGHEADS change everyone's (world cheats: docs/mmo.md §14).
  - **Collectibles on the map**: in the pause menu's map, Tab (or L1) shows the hidden packages left, then the rampages,
    then nothing, their count under the city's logo (Orthros' icons: a box, a skull).
- **Vice Extended's tuning** (D142, `revc-orthros-vext-tuning.patch`, `src/extras/orthros_tuning.h/.cpp`, 2026-11-30, the
  owner's wish: Vice Extended's tuning in the GARAGE), in the story, the free mode and the shared world:
  - **The parts**: on Vice Extended's 13 cars whose models have its `vm_` frames — Banshee, Blista Compact, Comet,
    Deluxo, Greenwood, Infernus, Phoenix, Rancher, Sabre, Sabre Turbo, Sentinel, Sentinel XS, Stinger, each its own set
    (the Sabres and the Blista take every one) —: 9 spoilers, side skirts, a roof scoop, 4 bonnet scoops, 2 kinds of
    bonnet vents (oval, square), painted in the car's first colour, their damaged models shown after a hit. The wheels on
    any car it takes: the game's ten and Vice Extended's own six (Classic II, Saloon II, Light truck II, Off-road II,
    Saloon III, Spoked; its `wheels.DFF` draws the game's ten too). Its settings on any car it takes: the engine (4
    levels: its acceleration added, 0.5 to 2 of its units), the brakes (4), the suspension lowered (3), the armour (4:
    the damage divided by 1.25 to 2), bulletproof tyres, hydraulics. The cars it takes: not the emergency vehicles, the
    bus, the tank, the coach, the Dodo (its `CGarages::IsCarModifiable`), nor the aircraft, boats, bikes and toys.
  - **In the garage**: its third view, "Tuning" (V after the list, or its button after "Grid" and "List"), for the vehicle
    the player is in: a card for each option its frames take, each kind's "none" first — the first tab every kind under
    its heading, then one tab a kind (wheels, spoiler, side skirts, roof scoop, bonnet scoop, bonnet vents, engine,
    brakes, suspension, armour, tyres, hydraulics) —, each picture the car as that option would make it (its other parts,
    its colours: the parts' models put on the picture's copy for its drawing); the shared grid's search, hover and
    scrolling (`orthros_cards`). A click (or Enter) puts it on — "none" takes the kind off —, free, as the garage makes
    a vehicle, the list open, its pictures made again; the help line says what was done. Out of a car, in one it does
    not take, or without the mods' files, the view says so. Not ported: Vice Extended's window tint, its paint shop
    (rims, spoiler), its supercharger (dead there: no model has its frame), its mod garages (its `main.scm`) and its
    debug-menu shop.
  - **In the traffic**: Vice Extended's random parts (one car in fourteen: its wheels, its suspension and each part at one
    chance in two), the car generators' parked cars too.
  - **Saves**: a car a garage of the game keeps keeps its tuning — `CStoredCar` stays 40 bytes: the parts in its flags'
    bits 8-23 with a mark in bit 31, the settings in its 2 bytes of padding; the game's own records have no mark, so the
    game completed at 100 % and every older save load as before (nothing read from their padding). A car left in the
    street (the vehicles' pool's records, `COMPATIBLE_SAVES`' fixed blocks) does not keep it.
  - **The shared world**: a vehicle's state ends with its tuning code (4 bytes: an older client's reading stops before
    them, a newer one reads them only when they are there); a part put on or taken off is sent at once; a copy takes its
    owner's — the traffic's random parts alike. The hideouts' records keep the bits when valid (`TuningSanitize`).
  - **The files**: the mods' fragment `tools/re3/mods/vext-tuning.json` ("Mods of Orthros' Edition" below), built with
    the rest into `data/installers/vice-city-mods/build/2026-11-30-r27-tuning/`. Checked 2026-11-30
    (`data/proof/vice-city-vext-tuning-2026-11-30/`): see `revc-orthros-vext-tuning.patch` above.
- **Special vehicles: planes, a VTOL jet, a quad** (`src/extras/orthros_aircraft.h/.cpp`,
  `revc-orthros-special-vehicles.patch`, 2026-11-30, the owner: "ok, go" for the research's special vehicles — the VCS
  biplane and quad, San Andreas' Shamal, Hydra and Dodo —, "pilotables et agréables"). Everything is told by a vehicle's
  handling line, never by its model, so any added vehicle gets it from its data:
  - **planes**: a car whose handling has the game's `HANDLING_IS_PLANE` (VC's own cars never have it: only the RC
    Baron, which keeps its own flight) flies as the game's generic plane — `CVehicle::FlyingControl`'s plane model,
    rewritten in `PlaneControl` with the numbers of the vehicle's own flying line (`$` in the handling data: an added
    handling's, read beside the game's table of its aircraft by the mods' patch), its thrust as the seaplane's (no tenth),
    its lift fading out above 350 m — instead of the flying-cars cheat's. Its wheels roll on the ground (taxi, brakes,
    the front wheels steering; kept straight while the player does not steer — the game a pilot's feet on the rudder:
    a tail-dragger's light tail wheels let it swing round otherwise), its engine's thrust takes it up once fast enough. Controls (keyboard and mouse, as San
    Andreas' planes): W/S the throttle (and the brakes on the ground), A/D the ailerons — a banked turn, the game's plane
    coupling them with the rudder —, Q/E the rudder (the camera's look left/right is off in a plane, as in a
    helicopter), the arrows Up/Down the elevator — the nose down/up; the arrows' default throttle is then W/S' alone —,
    and the mouse as San Andreas' "mouse flying": a stick it pushes, coming back to the middle by itself (forward the
    nose down — the game's mouse inversion setting applies —, sideways the roll; its push scaled by the game's mouse
    sensitivity); the gamepad's sticks and the numeric keypad's turret keys as the game's. The free camera's mouse look
    is off while the mouse flies a plane, and Vice Extended's drive-by never happens in one (`CPlayerPed::
    CanUseDriveBy` refuses a vehicle whose handling says `IS_PLANE`): in a plane the mouse flies and the fire key is the
    plane's. Its moving parts turn with it, found by their frame's name as San Andreas'
    planes name them: the propeller (`prop*`, `flywheel`) with the engine's speed, the ailerons (`aileron_l*`,
    `aileron_r*`), the elevators (`elevator*`), the rudder (`rudder*`), the nozzles (`nozzle*`, `thrust*`, `dysz*`);
    a copy's from its turning. Its engine sounds (`cAudioManager::ProcessOrthrosPlane`): a propeller's as the Skimmer's,
    a jet's (`HANDLING_ORTHROS_JET`) as the airport's airliners', their pitch and loudness following the engine's speed
    (the throttle, idling while it runs). The GARAGE puts a plane ahead of the player as any vehicle, where its whole
    shape is clear (since `revc-orthros-cards-equipped.patch`, the owner: "ils devraient spawn devant moi comme les autres
    véhicules"; until then on Escobar International's long runway, behind a teleport): its nose away from him, its
    nearest part 2 m past his front, tried 4 m further each time up to 50 m, straight ahead, then turned 45° and 90°
    either way; a place taken when its collision box, sampled every 2.5 m with spheres of 0.9 m at 1.6 m and 3.2 m above
    the ground under it, touches no building, vehicle or object (`CWorld::TestSphereAgainstWorld`) on dry ground nowhere
    1.5 m higher or lower than under its middle — none: no plane, the player told to try an open place. Its cards' notes:
    "Plane (W/S throttle)" / "Avion (Z/S : gaz)".
  - **`HANDLING_ORTHROS_VTOL`** (0x20000000): vertical take-off and landing — the horn (Shift, a gamepad's L3) turns
    its nozzles down, and up again, in 1.5 s; nozzles down it hovers as the game's helicopters (`Hover`: the Hunter's
    flying line) — W/S up and down, the arrows/mouse/A-D tilting it to move, Q/E turning it —; between the two the
    plane's and the hover's pushes share the work. Note "Vertical take-off (Shift)".
  - **`HANDLING_ORTHROS_ARMED`** (0x40000000): the Hunter's weapons where they fit on the model (from its collision's
    box): two rockets at a time on the fire key (from under the wings, along the plane with its speed: the Hunter's
    case of `CProjectileInfo::AddProjectile`), the Hunter's machine guns on the handbrake key in the air (on the ground
    it brakes), aimed as the Hunter's (`CWeapon::FireInstantHit`, `DoDriveByAutoAiming`). Note "Gun and rockets".
  - **`HANDLING_ORTHROS_JET`** (0x10000000): a jet's engine sound, no propeller.
  - **quads**: a car whose handling has `HANDLING_IS_BIKE` — four wheels and a car's physics —, ridden astride:
    `CPed::AddInCarAnims` gives its rider a motorbike's riding pose (the model's anims, its definition's `biked`…; the
    dirt bike's when it names none), `CPed::DriveVehicle` leans him into the turns (the motorbike's left and right
    anims at the steering's share), its handlebars (`handlebar*`) turn; the camera is a motorbike's. Note "Quad".
  The flags are the handling line's flags' high bits, free in VC's (hexadecimal, below 0x80000000). In a shared world
  a plane's copy flies as its owner's (`mmo_entities.cpp`: its engine's speed and its nozzles in the state's extras,
  its moving parts from its turning), shared twice as far as other vehicles (`SeenFarther`: 500 m, 600 m for a
  driven one); its rockets are projectiles as the Hunter's (`mmo_combat.cpp`). No change to the saved games (nothing
  of a plane's own is saved: a plane loaded starts with its engine stopped and its nozzles forward).
  The models (`tools/re3/mods/special-vehicles.json`, a fragment of the mods' recipe named by its `include` —
  `tools/re3/mods.py` merges a recipe's fragments, one per pack, into it): San
  Andreas' Hydra, Shamal and Dodo as MW_29 converted them for Vice City (gtagarage.com 22172, 22181, 22157: their DFF,
  TXD and COL as they are), the Vice City Stories biplane and Splitz-6 ATV of AiExcel's VCS Vehicles Full Pack (the
  ATV as it is; the biplane, a replacement of the wrecked Dodo, made a car by `tools/re3/mods/biplane.py`: four wheel
  dummies where its wheels are — its own wheels shown, the generic ones hidden —, the pilot's seat, its three blades
  taken out of its body onto a frame `prop` at their hub, and a collision of its own); their numbers 6300-6304, their
  handling lines (with their flying lines) and names (English, French) in the recipe; all of them in one archive of
  `data/installers/vice-city-mods/orthros-special-vehicles/`, each file's provenance in its receipt.
  Test commands `aircraftat <x> <y> <z> <heading>` (the player on foot put at a runway's end; the GARAGE's
  `garagespawn` then puts the plane ahead of him, `garageboard` him at its controls), `aircraftinput <throttle> <pitch>
  <roll> <yaw>|off` (the controls held), `aircraftvtol`, `aircraftfire`, `aircraftseen`; state key `aircraft` (model, plane,
  quad, airborne, alt, kmh, engine, nozzles, input, parts, rockets, shots, rider, seen: a
  copy's frames, steps more than 2 m off its speed, steps backwards, `copies`: every plane in the pool). Checks:
  `mmo-check --scenario freeplanes --planes biplane,shamal,sadodo,hydra` (alone: each plane out of the GARAGE onto the
  runway — `garagespawn` —, the keyboard's W and Down arrow and the mouse's stick, full throttle, take-off and climb, the
  first one landed again by a flown approach — the sink held by the elevator, the flare —, the others banked and filmed;
  the last, the VTOL jet, rising straight up and firing), `--scenario planes --planes biplane,hydra` and `--scenario quad
  --quad splitz6` (two players: B beside the runway sees A's plane fly — each of its copy's frames against its speed —,
  A's rockets seen by B; the quad out of A's GARAGE, got on with the enter key, ridden astride, rolling, seen by B).
  2026-11-30, the patch over `revc-orthros-mods.patch` (the mods' WIP 876cf816, after plus-r16's), the five vehicles
  installed by `tools/re3/mods.py` from `tools/re3/mods/special-vehicles.json`, `--discard`: freeplanes 17/18 (168 s; the
  biplane's landing, then failed, made a flown approach since) and 12/12 with the landing (87 s: touchdown at 23 km/h,
  whole and upright); planes + basic 16/17 (234 s: B saw A's biplane over 263 frames at 115 km/h, no step 2 m off its
  speed, none backwards, 0.16 m at most; the quad then failed on a page key, the engine's `key f` since) and quad 7/7
  (156 s); `freesaves` 16/16 (a free game saved, reloaded, continued and loaded with this engine). Rebased after
  plus-r21's 23 patches (the mods merged, Vice Extended's aiming before it): freeplanes biplane + Hydra 12/12 (84 s; the
  first try's approach overshot into the sea, a lower circuit since), quad 7/7 (114 s), `freesaves` 17/17 (179 s).
  Photographs and clips: `data/proof/vice-city-special-vehicles-2026-11-30/`.
- **The free mode**, a game of its own. Since `revc-orthros-water-loadmenu.patch` (the owner's wish, 2026-12-01: from a
  free game, "Load Game" listed only the story's saves) the main menu has one way for both modes: "Continue" (the latest
  game of either mode — the story's autosave too —, greyed without any; latest by the time the game wrote in each save's
  header when it saved it, `FindLatestGame`, read again at each press: the same after a reload or an account's backup
  restored, whatever the files' dates), "New Game" (its page, `MENUPAGE_FREE_MODE`:
  "Story Mode" — the game's new game — or "Free Mode" — the game completed at 100 %, `orthros/freemode.b` from the
  version folder, loaded as it is, checksum and level read as a slot's —), "Load Game" and "Delete Game" (the game's own
  pages, a selector above their slots, "Saves: Story Mode / Free Mode" — Left, Right, Enter or a click —, opened on the
  mode being played, else the latest game's; a game loaded is of its list's mode), "Multiplayer", "Options", "Quit";
  the pause menu's "Start New Game" page has the same "New Game", "Load Game" and "Delete Game" (the free mode's own
  page, its "Continue", "New Free Game", "Load Game" and "Delete Game", is gone: `OrthrosExtras::ContinuePress`,
  `LoadPress`, `DeletePress`, `SavesModePress`, `ListsFor`). The game completed at 100 %: the whole city open, every
  property bought with its income, everything unlocked (200 health and armour, the rewards at the mansion). Its saves are
  files of their own, `userfiles/GTAVCfree<n>.b` (the story's stay `GTAVCsf<n>.b`, in the same profile). A game started
  from them is a free one: its pause menu has "Save Game" (the game's own text, `GMSAVE`; a story game's too since
  `revc-orthros-story-save-anywhere.patch`, its own rules below): a safe house's save
  screen anywhere, except during a mission (greyed out: its script would be saved half way), without the six hours a
  safe house's save lets pass; a safe house's save and a mission's quick save (retry) go to its files too. The texts
  the game's files lack ("Free Mode", "Continue", "New Free Game", in English and French) come from the engine
  (`CText::Get`, keys `ORT_*`). The page keeps a save the moment the engine has written it (the profile's "Saves",
  above); `tools/re3/mmo-check.mjs --scenario freesaves` (a signed-in QA account) checks it as the owner plays: out of
  the mansion (`teleport 0`), the weather forced by a cheat (the saved game's mark), the pause menu's "Save Game" in
  the first slot, the save in IndexedDB at once (its bytes), the page reloaded at once: the save back among the
  engine's files, the main menu's "Continue" on it (its weather and place, not the game completed at 100 %), and after
  another reload "Load Game" listing it, its selector on Free Mode (its first slot loads it); `--scenario loadmodes`: a
  free game loaded from the main menu's "Load Game", then a story game from that free game's pause menu (its selector
  opened on Free Mode, switched to Story Mode); `--scenario storysaveanywhere` ends on "Continue" (the story game it
  saved, later than the free games of an account freesaves ran on before: the inverse case). The scenarios' main menu
  rows (`mainMenuRow`) read the cursor before each key: until 2026-12-01 a first Down was sent whatever the row and
  "Continue", the first row, was reached only when the engine missed that key — when it read it, Enter chose "New Game"
  (`freesaves` 16/17 on plus-r35: the "New Game" page, the engine right; since, on the same plus-r35 and one account,
  loadmodes 6/6, freesaves 17/17, storysaveanywhere 11/11: `data/proof/vice-city-continue-latest-2026-12-01/`). Its first run on an account takes minutes — the game completed at 100 % starts in the
  mansion, a frame every few seconds here, and neither the teleport nor the pause menu is let in before its fade-in
  ends. 2026-11-29: 16/16 in 60 s; the same check on the previous page code failed as the owner saw (the save missing
  from IndexedDB 2 s after it was written, gone after the reload, "Continue" on the game completed at 100 %, nothing
  to load).
- The version folder's `orthros/freemode.b` is a 100 % save of the PC game (retail Windows script) from GTA Save N
  Play (`gtasnp.com/Go49AJ`, unmodified: "Keep your Friends Close…", 100 %, $654,319, 200/200 health and armour),
  201,828 bytes, sha256 `99106509…ef7c9b35` (the manifest's `installedFrom`). It loads in reVC as it is: Tommy in his
  mansion on Starfish Island. Its site's checklist has all 109 items done (story, assets, Phil Cassidy, side
  missions, packages, rampages, jumps); what the game leaves open after 100 % stays (Sunshine Autos' races, the
  stadium, the shooting range, RC vans, ice cream sales, the Boatyard's runs: the owner's choice, 2026-10-20). Its
  player had left five of the cell phone's calls unanswered — story conversations, the phone ringing for them every
  20 to 60 s (`main.scm`'s CELL thread: a call rings until answered). A free game loaded has them marked made
  (`OrthrosExtras::GameLoaded`: `$1139`, `$1140`, `$1158`, `$1162`, `$1164`, for the PC script whose main part is
  204,596 bytes). Found by replaying that thread on the save's variables (its every condition evaluated, the player
  answering): only these five, wherever Tommy is; none once they are made. All of GTA Save N Play's 100 % saves of
  the PC script have the same pending state.
- Its learned prefetch list and shared first-launch profile started as the reVC card's (2026-10-20, the server
  stopped meanwhile: it keeps both in memory): the same game files, the same `Audio/sound.cache`. Learned from its own
  first sessions, before any seed, the list put the ~1,200 audio files the game reads to build that cache first —
  1,238 files and 103 MB loaded before the start, instead of 20 files and 19 MB.
- **The multiplayer** ("Multiplayer" / "Multijoueur" in the main menu, after the free mode; the version's `mmo`:
  `{ "maxCharacters": 8, "maxPlayers": 16, "records": [[256, 267]] }`): a shared, persistent Vice City for the
  signed-in accounts of the Orthros server — characters (pseudo, appearance, money, weapons, place), the free mode's
  100 % world, missions and activities off, the others seen with their pseudo and wanted stars, traffic, pedestrians
  and police shared, PvP, chat on T, `teleport`, cheats for the server's administrators only, garages kept by the
  server. The whole design, the wire protocol and how it was checked: [docs/mmo.md](mmo.md) (DECISIONS.md D102). The
  server's hub is generic (`src/server/mmo.js`); everything Vice City is in the engine (`src/extras/mmo/`).

Checked 2026-10-20 in headless Chromium (SwiftShader), the engine's state read from a trace of a development build
(menu, page, option, fade, the game's kind): the main menu's "Mode libre", its page, "Continuer" on the game completed
at 100 % then — a second session — on the save made since, the pause menu's "Sauvegarder partie" through the save
screen to "Sauvegarde terminée" (`GTAVCfree3.b` written), HELP in English and French at 1280 × 720, 1024 × 768 and
800 × 480; on the server, `tools/re3/check.mjs --keys ArrowDown,Enter,Enter` (the city through the main menu; with
`--reload`, the same profile on another browser signed in to the account) and `--new-game`. Under SwiftShader the
mansion draws under a frame a second (the page's thread idle 93 % of the time: the GPU process's rendering), and the
game lets its pause menu open only once its screen has faded in after the load — minutes there, a second or two at
60 frames a second.

### How far the city is drawn (Orthros Edition)

2026-11-30, the owner: "niveau moteur de jeu, on peut augmenter la distance de rendu ? Mets au max par défaut, tout au
max." What limits the view in reVC (`src/extras/orthros_render.cpp` tells it in full):

- the camera's far plane, the time cycle's (`data/timecyc.dat`, by weather and hour: 2,000 m clear, 1,150 cloudy, 650
  rainy or in the hurricane, 150-250 in the fog), the fog thickening linearly from its start (10-100 m) to it — what
  the weather means to show, left as it is;
- each model's draw distance (its IDE line) times the camera's LOD multiplier (70 / the field of view, times the menu's
  "Draw distance", `CRenderer::ms_lodDistScale`: 0.925 to 1.8, 1.2 by default; the scan of the detailed objects' sectors
  goes to 300 m times it). The far view is the LOD models' (1,078 low copies of the city's blocks, 6.5 MB in all; a
  quarter of them 700 m, the median 800, the 90th percentile 2,000): at the game's maximum, 1.8, most end at 1,260-1,440 m
  of a clear day's 2,000;
- the map memory option ("Island loading", `NO_ISLAND_LOADING`): low (the engine's default), an island's LOD models are
  drawn on that island only, the other one as a single low model; high, both islands' — the other shore's skyline;
- the streaming's memory (123 MB of models, the budget of a 256 MB machine): 23 to 45 MB used at every setting below.

`revc-orthros-render-distance.patch`: the menu's draw distance goes to 3 (`DRAW_DISTANCE_MAX`; the slider's 16 steps
over 0.925-3, an ini file's value clamped to it), every model drawn 3 times its own distance: the LOD models reach a
clear day's fog (700 m × 3 = 2,100 m), the detailed ones (trees, props, the blocks' details) come in 3 times farther —
less popping in. A separate, larger scale for the LOD models alone was tried (detailed models kept at 1.8, LOD models
1.67 times farther): about as many draws, 1 ms less a frame, the near popping kept — not kept.

Measured with `tools/re3/mmo-check.mjs --scenario render` (A's camera fixed — `view` —, B's page frozen, noon, clear
weather; 1280 × 720; `MMO_RENDER_DISCARD=1`: every WebGL call made, the rasterizer discarded — the CPU's cost, 50 to 170
frames a setting —; the engine's work a frame from the bench probe, `tools/bench/port-perf.mjs`; the streaming's memory
from the engine), 2026-11-30, the engine then over `-plus-r13`'s patches, the server's load 10-20:

| view, setting | draws a frame | engine's work p50 / p90 (ms) | streaming (MB) |
|---|---|---|---|
| above Ocean Drive, the game's default (1.2, islands low) | 818 | 3.7 / 5.6 | 23.5 |
| — the game's maximum (1.8) | 1,424 | 5.4 / 7.6 | 24.2 |
| — 1.8, islands high | 1,464 | 5.7 / 7.8 | 24.5 |
| — 3, islands high (the new defaults) | 2,193 | 7.3 / 10.8 | 28.0 |
| — 4, islands high (past the slider: measured only) | 3,067 | 8.1 / 10.9 | 34.8 |
| — 3, islands high, the Neo pipelines | 4,790 | 27.0 / 38.2 | 34.8 |
| over the bay, the game's default | 860 | 3.8 / 5.6 | 34.8 |
| — the game's maximum | 1,308 | 4.4 / 5.8 | 35.8 |
| — 1.8, islands high | 1,362 | 4.9 / 6.2 | 37.4 |
| — 3, islands high (the new defaults) | 3,287 | 7.6 / 9.1 | 41.4 |
| — 4, islands high (past the slider) | 3,328 | 8.0 / 10.1 | 44.6 |
| — 3, islands high, the Neo pipelines | 6,123 | 195 / 213 | 44.6 |

Photographs (`data/proof/vice-city-godmode-render-2026-11-30/`, with the measures): the bay from 80 m above the hotel,
west to Starfish Island and the mainland, at the game's default, the game's maximum and the new defaults (SwiftShader
at 1280 × 720 — 12 cores for that run, a frame every 10 to 25 s: the streaming never settled and the clock moved
between them; compare the far shore, the palms and the blocks, not the light), and the help's list with GODMODE.
What a GPU does with it is not measured here (SwiftShader draws a frame of the bay in 5-30 s at this load): 3,300
draws of Vice City's low-polygon models are little for the owner's RTX 4050; the CPU's share — the engine and Chrome's
WebGL calls — doubles (7.5 ms instead of 3.8 on this server's cores), within a 60 Hz frame on the owner's laptop.

The defaults, `re3.defaults` (with `re3.unchosen`, "The profile" below): `DrawDistance` 3, `IslandLoading` 2 (high),
`MultiSampling` 2 (4x — any level asks Chrome for its antialiased context, 4x, `librw-webgl-samples.patch`). Left as
they are: the PS2 alpha test (on in the engine's defaults already), the colour filter (the PS2's, the engine's
default), the motion blur (off: in reVC it replaces the colour filter with the PS2's trails — a blend of the last
frame, a look, not more detail), the Neo pipelines (vehicles, rim light, light maps, road gloss: 2 to 7 times the draws
and 4 to 50 times the engine's work, above), the pedestrians' and cars' densities (the game's play, not its picture),
the brightness. The resolution is the page's: the game renders at its canvas' size in CSS pixels, which is the
screen's own at a device pixel ratio of 1 (every re3 session's telemetry of the last days: `dpr` 1); a higher ratio
would need SDL's `SDL_WINDOW_ALLOW_HIGHDPI` and the mouse mapped again (not done).
Multisampling: on a GPU it is four samples a pixel for every draw and a resolve at each of the colour filter's screen
copies — memory bandwidth, which an RTX 4050 has plenty of for this game; under SwiftShader it cost 4 to 5 times the
frame (r1 against r2, above); its CPU cost is nil (one resolve call). The owner plays on his laptop's RTX 4050:
on. A player on an integrated GPU turns it off in the Graphics menu ("Anti-aliasing"). The checks run without it
(`tools/bench/port-perf.mjs` `noMultisampling`: their pages' WebGL contexts made with `antialias: false`, the game
believing it on; `MMO_MSAA=1` keeps it): with the default's 4x every SwiftShader page of `tools/re3/mmo-check.mjs` and
`tools/re3/check.mjs` would draw 4 to 5 times slower (r1 against r2, above), on a server where a page already draws a
frame every one to ten seconds.

### Mods of Orthros' Edition

Since 2026-11-30 (the owner's choices, D142; their licences do not matter to him: he alone plays his game) Orthros'
Edition can carry mods of Vice City made of files — models, textures, data files —, laid over the game's without a
change to them, and read by the game as its own. What cannot work is said in the research report
(`data/proof/vice-city-mods-research-2026-11-30/rapport.md`): `.asi`, `.dll`, CLEO, limit adjusters, ENB/ReShade.

**The mechanism** (`revc-orthros-mods.patch`, `src/extras/orthros_mods.h/.cpp`, all under `ORTHROS_EXTRAS`, optional
files: without them the game as it is):

- `data/orthros/mods.dat`, a level file of the game's own format loaded after `data/default.dat` and before
  `gta_vc.dat` (`OrthrosMods::LoadLevel`, from `CGame::Initialise`): its `CDIMAGE` lines add the mods' CD images
  (`models/orthros/<group>.img` and its `.dir`), its `IDE` the added vehicles' definitions, its `COLFILE 0` their
  collisions. The game reads the images' directories from the last to the first, `models/gta3.img` last, and keeps the
  first entry of a name (`CStreaming::LoadCdDirectory`): a model or texture dictionary of a mods' image replaces the
  game's of that name, without the 327 MB image being touched; a new name adds one. Each image is read at random as
  the game needs it and loaded whole in the background (`OrthrosFileComplete`, as gta3.img): the mods are in small
  images by kind — a change to one kind reloads that image only. At most 6 (the game's 8 CD images, gta3.img one of
  them). Orthros' own line, which the game's reader skips: `REPLACE <file> <mod's file>` — a texture dictionary the
  engine lays over the game's (its PS2 `particle.txd`, in the release's `gamefiles/`, above the version folder) replaced
  by the mod's when loaded (`CTxdStore::LoadTxd`).
- `data/orthros/text.dat` (`KEY|English|French`, UTF-8): the texts the game's text files lack — the added vehicles'
  names, under their definitions' game names —, asked for as the game's (`CText::Get` → `OrthrosExtras::Text`).
- `data/orthros/extensions.dat` (`extension|id|badge en|badge fr|name en|name fr`, since
  `revc-orthros-cards-collections.patch`): the games and packs the added items come from — the grids' badges and their
  "Extension" filter (orthros_cards.h), in the filter's order; an item of none is the game's own. Written from the
  recipe's `extensions` (its fragments' merged, an id once).
- `data/orthros/vehicles.dat`: the garage's added kinds (`kind|id|tab en|tab fr|heading en|heading fr`) and vehicles
  (`vehicle|model|kind|sound|notes|role|patrol|extension`): the garage lists the game's 100 vehicles, then these (its
  table is no longer fixed: `MAX_VEHICLES`, the tabs up to 24 — `Cards::MAX_TABS`), each in one of its kinds — what it
  is, since `revc-orthros-cards-collections.patch`: `sport`, `muscle`, `saloon`, `classic`, `suv`, `van`, `truck`,
  `race`, `bike`, `police`, `military`, `emergency`, `service`, `utility`, `boat`, `heli`, `plane` (before it: `air`, a
  helicopter's or a plane's by its type, `taxi` the services', `special` the machines'), or an added one (a `kind`
  line, its own tab; one of the garage's ids there is no second tab) —, its notes the garage's own ids (`siren`,
  `army`…: `mods.py` refuses one not true of it), its role and patrol (the more cars', `orthros_vehicles.h`), its
  extension (an id of `extensions.dat`); an added vehicle makes the sounds of the original it names (the audio's tables
  have the game's vehicles only: `OrthrosMods::SoundModel` in `cAudioManager::ProcessVehicle`).
- `data/orthros/skins.dat` (`skin|model|category|m or f|English|French|extension`; `extension|model|extension` for a
  game's skin a mod replaced — the HD pedestrians —: the dressing's badge and filter): skins added to the shared list
  (`mmo_skins.cpp`: the dressing, the lobby's picker, the inventory) — special models (a DFF in a mods' image without an
  IDE entry, worn by name as Tommy's outfits are); an added outfit of Tommy's comes after the game's twelve, named by
  its own texts. The skins' module reads the models from the mods' images too (their directories read as gta3.dir's,
  a mods' entry first): an HD pedestrian replaced shows in the dressing as it is in the street.
- The handling file takes names the game does not know (an added vehicle's own handling): each a handling of its own
  after the game's (`NUMHANDLINGS + n`, 120 at most), its bike, flying or boat lines (`!`, `$`, `%`) beside them
  (`cHandlingDataMgr::FindOrAddHandling`). A vehicle's IDE line may also name a handling of the game's (the added
  vehicle drives as that one).
- Limits raised: `VEHICLEMODELSIZE` 110 → 360 (the game's 107 vehicles), `TXDSTORESIZE` 1,385 → 1,900 (the game uses
  1,385 to the last one), `MAX_CAR_MODELS_IN_ARRAY` 25 → 80 (a traffic class's models). The added vehicles' model
  numbers are above the game's (6000 on; `MODELINFOSIZE` is 6,500, the game's last 4,793): its saves, which hold the
  game's numbers, are unchanged — the free mode's game completed at 100 % loads as before.
- A vehicle with wheels of its own — the convention of DMagic1's wheel mod, a Windows plugin: frames `wh_lf`, `wh_rf`,
  `wh_lb`, `wh_rb` holding the wheels' atomics beside the `wheel_*_dummy` frames — has them turn with the dummies instead
  of the generic wheel its definition names (`CVehicleModelInfo::PreprocessHierarchy`: moved under the dummy, where they
  were). The game's vehicles have no such frames. (`revc-orthros-more-cars.patch` extends it to the other way models
  have their wheels: "More cars" below.)
- An added motorbike is ridden as the animations its definition names (`bikeh` a Harley, `bikev` a Vespa, `biked` a dirt
  bike, else a standard one: `CBike::CBike`, which knew only the game's six — a traffic bike of a new number failed its
  assertion, then the game in the rider's animations).
- Multiplayer: every player gets the same files from the server, so the same models under the same numbers; entities
  are replicated by number (`mmo_entities`), and the rules (handling, weapons) are everyone's.

**The tool** — `tools/re3/mods.py` (Python 3, standard library; `tools/re3/rwfiles.py` reads and writes the formats:
RenderWare chunks, texture dictionaries — D3D8/D3D9, DXT1/3/5, 8888, 888, palettes —, CD images version 1, COL1, PNG)
builds the folder from the archives as downloaded, and its recipe `tools/re3/mods/vice-city-orthros.json` says which file
of which archive goes where:

    python3 -I tools/re3/mods.py check tools/re3/mods/vice-city-orthros.json --installers data/installers/vice-city-mods
    python3 -I tools/re3/mods.py build tools/re3/mods/vice-city-orthros.json --installers data/installers/vice-city-mods \
      --game data/games/vice-city/base --engine data/engines/<the version's release> --out data/installers/vice-city-mods/build/<date>

It checks each archive's digest, extracts it in scratch with bsdtar (zip, RAR 4 and 5, 7z — nothing in it run; this
server's 7z leaves RAR 5 files empty, unar fails on some), merges texture dictionaries texture by texture, makes
textures from pictures, lightens them (halved, DXT-compressed by its own encoder, with mipmaps), writes the CD images
and `data/orthros/`'s files, and `build.json` (each file's size and digest, the archives used). The same archives and
recipe give the same bytes; the lightened dictionaries are cached in scratch (minutes in pure Python otherwise). The
build goes to a new folder; its `data/` and `models/` are copied into `data/games/vice-city-orthros/versions/1.1-orthros/`
(its `orthros/` kept). Other tools add their part: a source may be a folder another tool made (`{folder}`), and the
recipe's `weapons` section is `tools/re3/weapons.py`'s (`weapons.add_to_mods`). The recipe's `include` list names its
fragments, one file a pack beside it (`tools/re3/mods/more-cars.json`), merged after it: their sources, files, images'
files, kinds and added vehicles; a fragment with a `tool` is that tool's spec (`tools/re3/more_cars.py`: its `fragment`
makes the files in scratch and returns the part merged); `--include` adds one for a build. Every texture dictionary the
tool writes is one the game reads (`rwfiles.txd_for_game`: San Andreas' D3D9 natives told the D3D8 way, the device id
0 — "More cars" below; the mods' own packs had none, 236 dictionaries checked). Added objects (`objects`: their IDE's `objs`
lines, then their model files — `MODELFILE`: a DFF's atomics given to the objects of their names, loaded once at the
start —, their textures in the generic dictionary through `texdictions`) are Vice Extended's tuning parts and wheels
(`tools/re3/mods/vext-tuning.json`: its 13 cars with their `vm_` frames in the `vehicles` image, standing for the game's;
its parts and wheels at 7000 - 7057; its archive `data/installers/vice-city-mods/orthros-vext-tuning/`, made from its
git history by `tools/re3/mods/vext_tuning_archive.py` — "Vice Extended's tuning" above).

**Adding a pack**: download its archive into a new folder of `data/installers/vice-city-mods/` with its `receipt.json`
(page, URL, bytes, sha256, date); add it to the recipe's `sources` (its archive and digest); then, by kind — a
replaced model or dictionary: a file of an image (`images[].files`: `{from: "<source>:<path in the archive>"}`, globs
allowed); an added vehicle: an entry of `vehicles.added` (model name, a free number, its DFF, TXD and collision — the
entry renamed to the model —, its IDE line's fields from its type on, its handling line(s) if its own, its colours,
English and French names, garage kind — what it is, one of the garage's (`mods.py`'s `KINDS`: never the pack's name) —,
extension — the game or pack it comes from, an id of the recipe's `extensions` (a new one declared there: its badge's
short name and its full name, English and French) —, sound, notes); an added skin: `skins` (its `extension` too; an
image's replaced pedestrians: their file entry's `extension`); a texture of a dictionary the game reads
whole (HUD, particles): `txds[].take`. `mods.py check --game` (and every build) refuses a kind that does not take the
vehicle's type (a helicopter among the cars…), a note not true of it (a siren without a siren's role…) or an extension not
declared. Build, copy, restart nothing (the server lists the version's tree again when it
changes); the engine is not rebuilt.

**What is installed** (2026-11-30):

- Effects (`models/orthros/particle.txd`, REPLACE of the engine's): the engine's PS2 particles, with 37 textures of
  HD Effects (Nobeus) where they are the same picture sharper — smoke, clouds, explosions, the fire's flame, blood,
  shadows, leaves, newspapers, sparks, wakes, glass —, each at 256 pixels at most, DXT with mipmaps (the pack's are up
  to 1024, uncompressed, without mipmaps: 28 MB the game reads at its start; 4 MB now, the engine's own 2.7 MB). Kept
  the engine's: the boats' icons, the coronas, the moon, the headlights' line, the gun flashes, the rain, the target,
  the cars' and water's reflections, the water's surface, the second flame (the HD ones are another picture, smaller,
  or made for an ENB). Water and Shadows Fix: nothing kept — its `particle.cfg` is the game's own, its `timecyc.dat`
  halves the draw distance (far clip 2,000 → 1,000) and starts the fog at 10 m for its ENB, its particle textures are
  HD Effects' but its water, reflections and sky ones, made for its ENB.
- HUD (`models/hud.txd`): Remastered HUD — its sights, viewfinder, laser dot and radio stations' logos —, its
  textures from 64 pixels DXT-compressed with mipmaps and at most 256; the fist's icon HD Weapon Icons'. The weapons'
  icons (in each weapon's own dictionary, as the game has them): HD Weapon Icons' "Final" pictures (the game's style,
  sharp, every weapon) at 256 pixels, DXT5 — Fixed Weapons VC's own icons are blurred and cover half the weapons.
- The map, the game's own everywhere (the owner, 2026-12-01: "je préférais le natif, avec les icônes natives"): the
  radar's tiles, the pause menu's map (`fronten2.txd`) — which the teleport's (9) and the inventory's (Tab) maps are —
  and the radar's 31 sprites of `hud.txd` (its disc, its centre, the player's arrow, the north, the blips — contacts,
  businesses, safehouses, Sunshine Autos' yard, the phone…) the game's, the same bytes: taken back from
  `game:models/hud.txd` over Remastered HUD's. Until then Hud and Map's 64 tiles (a satellite view) replaced the
  radar's (`models/orthros/radar.img`), the menu's map was made again from them (`menuMap`, `fronten2.txd`) and the
  blips were Remastered HUD's: all three gone from the recipe (a version folder installed before keeps
  `models/fronten2.txd` and `models/orthros/radar.img`/`.dir`: deleted at the install). Vice Extended's overlays of
  collectibles on the pause menu's map (Tab: the hidden packages, the rampages) are Orthros' own icons drawn in the
  radar sprites' style (tools/re3/vext/map_icons.py): unchanged.
- Vehicles: the game's 100 with Fixes and improvements to original cars (`data/default.ide`'s wheels and sizes,
  `handling.cfg`'s drives and suspensions, `models/coll/vehicles.col`), and added beside them, with numbers of their
  own (6000 to 6054): 14 of Vice City Stories' own vehicles (AiExcel's VCS Vehicles Full Pack: the Polaris V8, the
  Barracks OL ammo truck, the bulldozer, the forklift, the Streetfighter, the Ventoso, the WinterGreen and the VCPD's,
  the Violator and the Yola boats, the Air Ambulance, the Armadillo, Little Willie and the VCPD chopper — the garage's
  "Vice City Stories" tab; its Splitz-6 and biplane are the special vehicles' work, its Domestobot a remote-controlled
  toy, its Airtrain nobody drives), 40 real cars Vice City's were drawn after (Rawdogg's GTA VC Reimagined, episodes 1
  to 4: Mercedes W123, Dodge Polara, Oldsmobile 88, Chrysler Fifth Avenue, Chevrolet Nova and Caprice wagons, BMW E28 5
  series and M5, Lincoln Continental, Cadillac DeVille limousine, Buick hearse, Honda CRX, Cadillac Eldorado, Mercury
  Eight, Buick Riviera, Dodge Aries K, Oldsmobile Cutlass S, 442 and convertible, Mercury Cougar, Chevrolet Impala,
  DeLorean, Corvette C4, Testarossa, Porsche 911 Targa, Trans Am, Countach, Ferrari 365 Daytona, three NASCAR stock
  cars, the two derby bangers, Ford Ranger, Suburban, Blazer S10 and K5, F-350 cube van, Jeep Wrangler, Chevrolet 3600
  — the "Real cars" tab, each with its pack's own handling — its real figures — and the sounds of the car it inspired;
  episode 1's models from episode 2's fix of their windscreens), and Probe V12 HD among the sports cars (its own
  wheels, its 2048-pixel textures halved to 512). The civilian ones join the traffic of their original's class (a
  frequency of 4 against the game's 10). No duplicate:
  the VCS pack's versions of Vice City's vehicles (and the two other VCS packs') are the same cars as the game's,
  remodelled for the PSP (photographed side by side in the garage: the same shapes) — the game's kept, with the fixes;
  a pack's variant of another's (the FBI Washington of the Lincoln, the Love Fist limousine of the DeVille, the Cuban
  of the Mercury) left out.
- Weapons: Fixed Weapons VC's models and textures (`models/orthros/weapons.img`), the icons above.
- The cards' pictures: every model of the ARSENAL, the dressing and the garage read as the game reads it at the build's
  end (`mods.py`'s `item_problems`, beside `vehicle_problems`: the weapons' and skins' models there, their dictionaries
  read, their vertices near — the arsenal frames a weapon by every vertex —, their meshes whole; a build that would
  leave a card without its picture fails), and in the engine by `--scenario freepictures` below. 2026-12-01: the spiked
  bat's card had no picture — its model (Manhunt's, by way of San Andreas) has two vertices no triangle uses, 5.8e25 m
  away, which framed it to a speck; `weapons.py`'s compaction, which drops unused vertices, stopped at San Andreas'
  empty mesh extension (0x253F2FD, its flag 0): no longer.
- Pedestrians: ElChango's HD packs (African American, Latin, Japanese, "white" men and women, the Cortez crew: 81
  pedestrians replaced), their textures halved to 256 (512 without mipmaps in the packs) — and five outfits of Tommy's
  by Setogaya Jhonson (LCS suit, open outfit, smart suit, repo man, vintage suit), added to the dressing's Tommy (each
  was made to replace outfit 9 or 5: added under names of their own, the game's outfits kept). Vice Extended's
  pedestrians' colours (`vext-peds.json`, its dictionaries with two colours or more) only for the pedestrians these
  packs leave as they were (41 and its cop; `fillOnly`), compressed at their own size.
- The Vercetti mansion: Redecorated Vercetti Mansion's textures (`models/orthros/world.img`).
- The parachute (`parachute.json`, 2026-12-01): San Andreas' canopy and pack from SilentKiller's conversion of it
  (gtaall.com 260076, "Author: R*", a Sparrow's replacement: `gtaall-260076-parachute/`), split by
  `tools/re3/mods/parachute_archive.py` into two objects (`orthros-parachute/orthros-parachute.zip`: `paraopen`, its
  canopy made 1.6 times the conversion's size — San Andreas' is some three of its jumper's heights across —, and
  `parapack`), at 7200 and 7201, loaded at the start (`MODELFILE`), their one texture (`o_paratop`) in the generic
  dictionary ("The parachute" above).
- The jetpack (`jetpack.json`, 2026-12-01): San Andreas' from Junior_Djjr's, Firefly's and Runner's conversion of it
  (libertycity.net 126834 "Jetpack Mod", a VCN Maverick's replacement flown by a CLEO script, not used:
  `libertycity-126834-jetpack-mod/`), made an object of its own by `tools/re3/mods/jetpack_archive.py`
  (`orthros-jetpack/orthros-jetpack.zip`: its chassis without the conversion's invisible marker, its origin on its face
  against the wearer's back, its one texture in a dictionary of its own; the receipt measures its nozzles), at 7600 in
  the weapons' image with its dictionary `jetpack` (streamed when worn; `mods.py` refuses a dictionary of an object's
  own twice, as a model's), 26 KB ("The jetpack" above).
- Not installed: The Ultimate Asset Fix (only on Nexus, 5.1 GB, an account needed to download; its own fixes are
  edits of another pack's — Leftovers Fix — IDE and IPL files, not of the game's), Big Mission Pack (the owner's choice:
  it breaks the free mode).

**Checks** (`tools/re3/mmo-check.mjs`, the mods' folder in a test server's copy of the version):
`--scenario freemods` — alone, the free mode's game completed at 100 % ("Continue"), with `--mods-steps` among `villa`
(the mansion photographed once the start's fade is over), `hud`, `map` (the teleport's map), `garage` (its vehicles
counted: the game's 100 and `--mods-vehicles`; the tabs `--mods-tabs` photographed page by page), `drive` (each of
`--mods-car` and `--mods-original` made by `garagespawn` at the Ocean View's door, entered with the game's key, W held
— in a 480 x 300 window, photographed at 1280 x 720 —, left), `weapon` (`--mods-weapon` given by the arsenal: its rounds
grow), `dressing` (`--mods-skin`'s card, worn), `fire` (the nearby cars blown up by the game's cheat), `water`; and
`--scenario modsvehicles` — two players in the shared world: B makes an added vehicle (`garagespawn`), A sees it, the same
model number; `--scenario freepictures` — alone: every card's picture of the ARSENAL, the dressing, the garage and a
Sabre's tuning made and read back (orthros_cards' survey, `cardssurvey on`: each picture's drawn pixels counted and
the box they fill measured), none given up on, none empty or a speck, the spiked bat's card photographed, the
garage closed after its every picture with the game going on (a card drawn wrong chosen and photographed);
`--scenario freemap` — alone: the radar in town, the teleport's map, the inventory's, the pause menu's with Vice
Extended's overlays, photographed. Photographs: `data/proof/vice-city-mods-2026-11-30/`, `data/proof/vice-city-native-map-2026-12-01/`.
2026-11-30 (a loaded machine: 0.1 to 5 frames a second, a run 10 to 26 minutes): the free mode's "Continue" on the game
completed at 100 % with the mods (the city in 19-22 s), the mansion, the HUD and radar, the teleport's map, the garage
(155 vehicles; the added tabs' 54 pictures made), driven: the Polaris V8 (17 km/h within the check's window), the Probe
V12 on its own wheels (18 km/h), the Mercedes W123 (27 mph), the Streetfighter (31 km/h), the Stinger with the fixes'
wheels (30 km/h); the M4 given (+150 rounds, its HD icon), the HD jogger's card and worn, the cars blown up (fire).
The last runs: `--mods-steps drive --mods-car probev12,vcsstrf` 10/10 in 1,069 s; `--scenario modsvehicles --mods-car
rmerw123` 7/7 in 52 s (B's Mercedes W123, model 6014, seen by A). Found and fixed on the way: every
added handling read into one slot (the game's word search answers its count, not -1, for a name it does not know: a
car with a helicopter's flags froze the engine), a traffic motorbike of a new number (`CBike`'s assertion), the own
wheels drawn by the generic wheels' callback (invisible), the garage's list empty for a test command before any
opening.

**Weight** (2026-11-30's build: 23 files, 97.5 MB): what the player downloads more — read at the start, about 1.1 MB
more on the wire (compressed: `particle.txd` 1.05 MB instead of the engine's 0.27, `hud.txd` 0.09 instead of 0.02,
`fronten2.txd` the game's since 2026-12-01, the data files and the added vehicles' collisions a few tens of KB): about 13 s
at the owner's slowest 85 KB/s; read as the game goes and loaded whole in the background, the images, about 41 MB
compressed (the pedestrians' 24.8 — their models are 37 MB of it raw —, the vehicles' 12.5, the world's 1.2, the
weapons' 1.0; the radar's 1.6 no more since 2026-12-01): about 8 minutes at 85 KB/s, a model read on its own as soon as the game asks for it. `src/server/light-copies.js` knows DDS, TGA and ESM only: teaching it the TXD format would
give slow links lighter dictionaries (the pedestrians' and vehicles' images are the heavy part) — not done.

#### More cars

The research report's selection of cars (`data/proof/vice-city-mods-research-2026-11-30/rapport-voitures-armes.md`, its
groups 1 to 9; the owner: "ok pour tout, go", 2026-11-30): vehicles added beside the game's and the mods' others, with
numbers of their own (5800 to 5901; the mods' recipe's from 6000), none a duplicate of the game's, of the mods' (the VCS
packs, Reimagined, Probe V12) or of each other. They are a pack of the mods' recipe: its fragment
`tools/re3/mods/more-cars.json` (in its `include` list; each vehicle's archive — `data/installers/vice-city-mods/`, one
folder an archive with its `receipt.json` — and files, the Vice City vehicle the mod was made to replace, its figures,
names, colours, kind, traffic class, role), whose tool `tools/re3/more_cars.py` makes the files from the archives as
downloaded when the mods are built (`mods.py build`, above: the same command; a minute more).

- **What it does to the files** (the archives untrusted: read with the system's libarchive into memory, nothing run; the
  models rewritten through a RenderWare chunk parser; the same archives give the same bytes): a model of San Andreas
  gets Vice City's part names (`chassis` → `chassis_hi`, `<part>_ok` / `_dam` → `<part>_hi_ok` / `_hi_dam`: the
  engine picks a part's detail and damage by these), its light materials (San Andreas' engine colours them by the
  lights' state: (255,175,0), (0,255,200), (185,255,0), (255,60,0)) plain white, and its embedded collision (COL3, in
  the clump's extension) taken out and converted; the textures San Andreas keeps in one dictionary for every vehicle
  (`vehicle.txd`: `vehiclegeneric256`, `vehiclelights128`…) go into `models/orthros/more-cars-generic.txd`, laid over
  the game's generic dictionary (`TEXDICTION` in `mods.dat`), where the engine looks for a texture a model's own
  dictionary lacks (EXTENDED_PIPELINES' find callback) — once for the eleven cars instead of 1.7 MB each. Every
  dictionary is written as the game reads it (`rwfiles.txd_for_game`, the mods' tool's for every dictionary) — its
  count, its textures, an empty extension —: San Andreas' D3D9 natives made D3D8's (the same pixels, the header told
  the D3D8 way), the device id after the count Vice City's 0 (the game reads the two as one 32-bit number: D3D9's 2
  made it 131,072 textures more, "Failed to load saalpha.txd"), nothing after (the 928 S' carried 3.4 MB the game never
  read); every model its clump alone. A dictionary over 1.5 MB
  is lightened by the mods' tool (`txdResize`: textures above 512 pixels halved to it, DXT with mipmaps — a car
  seldom covers 400 pixels of the screen; 17 of the real cars). A vehicle's
  collision: the mod's own COL1, else San Andreas' converted, else the replaced vehicle's (`vehicles.col`) moved and
  scaled per axis from that vehicle's body box (its model in `gta3.img`) onto the new body's — the game's car
  collisions are some 17 spheres and a dozen faces around the body, the wheels its suspension lines. Its IDE line: the
  replaced vehicle's wheels, animations and level, its extras' rules only if the model has extras, its own traffic
  class and frequency.
- **Handling**: the line of a Vice City vehicle of its kind (its suspension, traction, centre of mass, flags), with the
  real car's mass, its body's size, drive, gears, engine and value, and its top speed and acceleration on the game's
  scale — the game's Cheetah, a 290 km/h car, has 230: 0.72 × the real top speed + 22 km/h (the Porsche 959's 317 km/h
  give 250, above the Infernus' 240), the engine's acceleration 15 + 12 × ln(a / 1.5) for a real 0-100 km/h in t s (a
  = 27.78 / t m/s²: a 10 s saloon 22, a 5 s supercar 31, the 959's 3.7 s 34). The Bully, Warriors and beta LCS packs'
  own lines are kept (renamed). Each a handling of its own (the mods' added handling names: room raised to 256).
- **Colours**: the real cars', from palettes of the time (sports, Ferrari, Lamborghini, executive, family, muscle,
  Japanese, trucks) as the game palette's nearest; a role's vehicle the original's (`carcols.dat`).
- **Names**: the cars' own, English and French (`text.dat`, keys `OC…`).
- **The garage**: each vehicle's kind — what it is (sports car, saloon, van, police, race car…) — and its extension —
  the game or pack it comes from: `real` (the real cars), `lcs`, `sa`, `warriors`, `bully` — in its fragment's entry
  (`kind`, `extension`, written by the tool into `vehicles.dat`; until `revc-orthros-cards-collections.patch` the real
  cars and each game had a kind of their own, a tab after the game's), their notes the role's (siren, armoured van, the
  ice cream van's tune).
- **Roles** (`revc-orthros-more-cars.patch`, `src/extras/orthros_vehicles.h/.cpp`): the game tells its police cars,
  taxis, ambulances, fire trucks, armoured vans and ice cream van by their model numbers; an added vehicle with a role
  (`vehicles.dat`'s sixth field, a vanilla vehicle's name) is told there as that one (`VEHICLE_ROLE`): its siren and its
  lights (`UsesSiren`, `CAutomobile::PreRender`), a police car's eye on the crimes it passes (`ScanForCrimes`), its
  locked doors, the cops, medics or firemen at its wheel (`CPopulation::AddPedInCar`, `CCarAI::AddPoliceCarOccupants`),
  what they say leaving it, the law's (`IsLawEnforcementVehicle`: the shared world's law entities too), a taxi's
  fares, light and jump (`CVehicle::IsTaxi`), the freebies of one the player takes (a police car's shotgun). With its
  seventh field (`1`) it takes that one's place on the streets now and then: one patrol car in three when an added
  police car is loaded (`CCarCtrl::ChoosePoliceCarModel`; the streaming asks for one every 20 s of play, deletable as
  the traffic's), the FBI's chase likewise, an ambulance sent to an accident one time in two (the Ford E-350). Its
  sounds are the role's (the siren, the tune: `vehicles.dat`'s sound).
- **Wheels of their own** (`CVehicleModelInfo::PreprocessHierarchy`): the game puts its shared wheel (`wheels.dff`, the
  IDE's wheel model, scaled by its wheel scale) on each `wheel_*_dummy`; the models made for the other games and most
  of these mods have their wheels in the model (DMagic1's wheel mod, an ASI, on Windows). One mechanism, the mods'
  `OrthrosOwnWheel` extended by this patch: a dummy's own wheel is the frame `wh_lf`… beside it (the mods'), else the
  atomics in the frames under it (these models': at a unit's size as the shared wheel). It is put on the dummy itself
  (its frames' transform baked into its vertices, once a geometry), where the game's code finds a wheel (the wheels-only
  cheat, the wheel lost in an explosion, the helicopters' hidden wheels), the dummy turning and scaling it as it does
  the shared one, drawn as the body; a placeholder the dummy had goes; a model with one wheel (San Andreas': under the
  right front's dummy) has it copied to the others. The left wheels are the same model turned round, as the game does
  the shared one. (Never through the shared wheel's `RenderWheelAtomicCB`: it reads a simple model's levels of detail,
  which a vehicle's atomic has not — a car's own wheel is drawn as its body: at its highest detail,
  `RenderVehicleHiDetailCB` or its alpha one, when its parts are drawn by detail (`_hi`), else as its parts are, at every
  distance — the special vehicles' planes.)
- **Limits** (the patch, over the mods'): the collisions' pool 4,400 → 5,000 (the game's levels hold some 4,250, every
  added vehicle one more), the added handling names 120 → 256 (their ids past 255: the handling's bike, flying and boat
  accessors take an `int32`, not the game's `uint8` — the garage's call too), and `CDarkel`'s table of the models the
  player destroyed (the game's 300 first models; an added vehicle blown up wrote past it) left alone for an added one.
- **Saves and the shared world**: the added vehicles' numbers are above the game's, so a saved game (its garages hold
  model numbers) and a shared world load as before; every player gets the same files, the same models under the same
  numbers; a vehicle is replicated by its number (an added one included: seen by the other players), its role's
  behaviour everyone's.

**Vehicles added** (86; the archives' pages and digests in `tools/re3/mods/more-cars.json`):

- Real cars of the time (gtaall.com, an archive a car, models made to replace a Vice City vehicle, added under their
  own numbers): Porsche 959, Ferrari 288 GTO, Lamborghini Jalpa, Porsche 911 Turbo (930), Porsche 928 S, Mercedes 500
  SEC Koenig, BMW 325i (E30), Mercedes 280 SE (W116), Chevrolet Camaro Z28, Buick Regal, Chevrolet El Camino SS, Lincoln
  Town Coupe, Ford LTD, Toyota Celica Supra, Toyota Sprinter Trueno AE86, Honda NSX; the services of the time: Dodge
  Diplomat FBI (role FBI, patrols), Ford E-350 ambulance (role ambulance, sent to accidents), Ford F700 armoured truck
  (role armoured van), Chevrolet Step Van (ice cream van: its tune), Dodge Monaco taxi (taxi), Jeep Cherokee XJ, Ford
  Bronco XLT, Dodge Ram; and LibertyCity's Ford LTD Crown Victoria 1983 pack: its saloon, its taxi (the Vice City Cabs
  livery) and its police car (VCPD; role police, patrols), in the pack's own colours — 27.
- Liberty City Stories (MAJEST1C_R3's PS2 conversions: the game's wheels, the closest Vice City vehicle's collision fitted
  and handling): Ballot Van, Belly-Up, Blista, Borgnine (taxi), Campaign Rumpo, Cartel Cruiser, Diablo Stallion, Forelli
  Exsess, Hoods Rumpo XL, Thunder-Rodd, Kuruma, Leone Sentinel, Mr. Wong's, Panlantic, Sindacco Argento, Yakuza Stinger,
  Yardie Lobo; its four sports cars — Hellenbach GT, Ghost V8, Deimos SP, Phobos VT — from the leaked beta (the Beta
  LCS Carpack: photographed beside the final game's of the big pack, as fine, and with their own collisions, handling
  and Vice City's reflections, its author's; the final ones left out). Left out too: the game's vehicles again, the Toyz
  van and the hearse (the game's Top Fun and Romero's), the Noodle Boy (the Pizza Boy's), the Ammo truck (VCS'), a
  helicopter and a boat.
- San Andreas (KenR's pack, MVL's): Alpha, Buffalo, Bullet, Club, Euros, Flash, Jester, Super GT, Turismo, Uranus,
  ZR-350 — its Banshee, Blista, Cheetah, Infernus and Sabre left out (the game's names).
- The Warriors (Qwerty Van Hallen's Xbox conversions, own wheels and collisions): its coupe, cube van, fire truck (fire
  truck's role), police car (police), the Rogues' car, Sally's car, sedan, truck, the Turnbull ACs' bus, van, wagon —
  its forklift left out (VCS').
- Bully (Qwerty Van Hallen's PS2 conversions, own wheels, collisions, handling): 70's Wagon, Bike Cop and the scooter
  (motorbikes, with bike handling lines of their own), Blue Skies Industrial Truck, Car Green, Delivery Truck, Domestic,
  Foreign, the go-kart, Limo Taxicab (taxi), the lawn mower, New Coventry Barricade Truck, Police Car (police), School
  Bus, Stepfather's Car, Truck — its Dozer and Warehouse Forklift left out (VCS' bulldozer and forklift), its Shop
  Regina and Shop Stallion too (the game's Regina and Stallion by name).
- In the traffic: the cars of the time and of the other games that fit a street of 1986, at the frequencies of their
  classes (exotic ones rare), the taxis among the taxis; the heaviest models (over 100,000 triangles: the AE86, the
  NSX, the Bronco, the Regal) and the police, FBI, ambulance, armoured and ice cream vehicles only through their roles
  or the garage.

**Weight** (what a player downloads more, in `models/orthros/vehicles.img` — read as the game needs its models, loaded
whole in the background —, `more-cars-generic.txd` and the data files' lines): 183 MB, about 82 MB compressed
(deflate; the server sends `/gamez` compressed) — the 27 real cars 165 MB (76 compressed: their models are 30,000 to
200,000 triangles, an interior and an engine each), the 59 other games' vehicles 18 MB (6). The models themselves cannot
be lightened without remodelling them; a slow link gets them as the game goes.

**Checked** (2026-11-30; a machine shared with other sessions' checks, load 7 to 41, 0 to 6 frames a second). On
`-plus-r24` + this patch, the test server's version folder `build/2026-11-30-r23-more-cars` (the mods, the special
vehicles and these; `-plus-r24`'s game files are `-plus-r23`'s): `morecars` with the Alpha alone (`MORECARS_GARAGE=0`)
9/9 in 781 s (27 km/h), `freesaves` 17/17 in 180 s. On `-plus-r23` + this patch, the same folder:
`tools/re3/mmo-check.mjs --scenario morecars --admins ...` (`MORECARS=saalpha,twcoupe`) 21/21 in
319 s — San Andreas' Alpha (its one wheel copied to the others) and the Warriors' coupe each made, seen by the other
player as a copy of its number, driven by its own engine (26 and 31 km/h: what the frames let through, not top speeds),
left; the garage listing 246 vehicles (the game's 100, the mods' 55, the special vehicles' 5, these 86), its "All",
VCS, Real cars, LCS, SA, Warriors and Bully tabs with their cards' pictures made; `--scenario freesaves` alone 17/17 in
74 s (a free game saved, kept in the browser, taken up by "Continue" and "Load Game" after reloads). Before, on
`-plus-r21` + this patch (the r21 build): the Crown Victoria police (role police) made, seen, driven 30 km/h and left —
its drive photograph right this time (the large flat shape of the first checks not seen again) —, the Alpha and the
coupe the same way, the garage 241, `freesaves` 17/17. The first of those runs left A in the Alpha: at a tenth of a
frame a second its getting out (a second and a half of the game's time) outlasted the three 45-second tries, and the
next `tp` put the player back at the wheel — `morecars` now waits for the car to stop and gives the getting in and out
two minutes a try (`MORECARS_GARAGE=0` skips the garage, `MORECARS_TABS` picks its tabs). Two runs at once share the
QA accounts: a `freesaves` beside a `morecars` met the "Two different saves" dialog (the shared world saved the same
account) — run them one after the other. Photographs: `data/proof/vice-city-more-cars-2026-11-30/` (`r21-*`, `r23-*`;
the first checks', on `-plus-r16`, without a prefix). What was not checked: every one of the 86 driven (eight of them
were, over the checks), a patrol car met in a chase, an E-350 sent to an accident (the roles' code is the game's own
for its vehicles, a model number read differently), the special vehicles with the wheels' one mechanism (their models'
wheels are each under its dummy, as before: the same drawing, by reading — the aircraft tab's pictures were not made
in time at 0.1 frame a second, no photograph).

#### The added vehicles' models, as the game draws them

The owner (2026-11-30): "Les models bug un peu ici" — in the garage's real cars, the Porsche 911 Turbo (930) without a
picture, the 928 S and the 959 white. Every added vehicle (146: the mods' 55, the special vehicles' 5, the more cars'
86) is now read back by the mods' tool as the game reads it, and what would show it wrong is made right by the
conversion — `rwfiles.py` (the formats: `txd_natives`, `Texture.problems`, `txd_completed`, `Dff`, `dff_for_game`),
`mods.py build` for every added vehicle, `more_cars.py` for its own —, never by hand. What was wrong (the installed
build of the r23 more cars, read so):

- **Dictionaries read by their declared sizes** (the 928 S, white): from its third texture on, each native texture of
  its dictionary declares 66,676 bytes, whatever its size (its tool's); the game reads a native by its content — its
  fields, its palette, each level by its own size —, then its extension, and finds the next one after it, so the 928 S
  had its 14 textures in the game the mod was made for. The conversion read them by their declared sizes: it kept 3.
  Now `txd_natives` reads them as librw does, `txd_for_game` writes them again with their real sizes.
- **Stray vertices** (the 930, no picture): two vertices of its chassis at 5.8e25 m, used by no triangle — invisible
  in the game, but the garage frames a card by every vertex of the drawn parts (`BoundsCB`), and the car shrank to
  nothing. Put back at their geometry's centre (a vertex a triangle uses onto another corner of it: its triangles
  collapse instead of spanning the city); its bounding spheres made again. The only one of the 146.
- The 959 was right: white is the first colour of its palette (as the 930's and 928 S'), its textures there.
- **Textures named and nowhere** (34 vehicles, 51 textures): the engine finds a material's texture in its model's
  dictionary, then in the generic one (EXTENDED_PIPELINES' find callback); else none — it makes no dummy — and the
  material is drawn in its colour alone, white for most (a missing environment map: no reflection). Taken, in that
  order, from the game's dictionary of the vehicle the mod was made to replace (the 928 S' low detail, the Oldsmobile
  88's `glendalespeca`, the bike cop's `pcj600speca`), its pack's other dictionaries (Reimagined's `white128a`,
  `enginetop4bit64`, `bloodranum8bit128`; the beta LCS' `xv_bodypanel`; the Bully pack's cracked glass), the game's
  other vehicles' (`black64`); San Andreas' environment maps (`vehicleenvmap128`, `xvehicleenv128`: the SA cars',
  the Lincoln's, the Hydra's, Shamal's and Dodo's) go into the generic dictionary with the other textures San Andreas
  shares. Six are nowhere — not in their archive, their pack or the game: the AE86's `cockpitlr` (56 triangles), the FBI
  Diplomat's `main`, `metropolice` and `moarextras` (its dash light, damaged boot, third extra), the Crown Victoria
  taxi's `reflmap` (an environment map), Little Willie's `xv_vcs_bikebits_genericb_cs` —: said so by their entries
  (`texturesNowhere`), their materials made untextured, as the engine draws them.
- **Formats WebGL refuses** (librw converts D3D8's DXT1/3/5 for WebGL, `d3d_to_gl3`, else through `rasterToImage`,
  which knows 1555, 8888, 888, 555 and their palettes): DXT2 (the beta Hellenbach GT's and Deimos SP's: told as DXT3,
  the same blocks); a DXT level not in blocks of 4 (WebGL's S3TC takes a level's sides as multiples of 4 — 1 or 2 past
  the first —, else refuses it and the texture is black: the El Camino's plate, 512 x 265, made again at 512 x 256); a
  texture without a level (the Cartel Cruiser's `xv_carundera`: the pack's). Also checked, none found: 565, 4444 and
  LUM8 uncompressed, a mipmapped raster with part of its chain (the engine allocates the whole chain, the rest left
  unwritten), a side past 2048.
- **Parts drawn at every distance** (27 vehicles, 145 parts; the "LOD absurdes"): the game draws a vehicle's part by its
  frame's name (`CVehicleModelInfo::SetAtomicRendererCB`) — "_hi" up to the detail distance (70 m), "_vlo" past it, any
  other always. Most real cars' mods name their interior, engine, lights, glass… neither: drawn at every distance (the
  AE86's 72,000-triangle interior, the Diplomat's 35,000 and its 32,000-triangle engine, a traffic car's whole model
  beside its low detail), their glass among the opaque parts (drawn before what is behind it, not after: the
  transparent ones' callback sorts them). Each such part named "<part>_hi" ("_hi_ok", "_hi_dam" for a part's states),
  the frames the game finds by name kept (`rwfiles.COMPONENT_FRAMES`), in a model drawn by detail (a plane's parts,
  drawn at every distance by design, kept); seven models without a "_vlo" part, drawn as nothing past 70 m (the 959,
  288 GTO, Regal, Celica Supra, Dodge Ram, Hellenbach GT, Little Willie), get one (`far_geometry`): their "_hi" parts at
  rest (not their damaged states) and their own wheels as the game puts them — own wheels are drawn as the body's
  "_hi" parts, so past 70 m without it — merged, one material a colour and a texture, then clustered on a grid of 32
  cells along the model's longest side (each cell's first vertex standing for the others of its material): the 959's
  90,012 triangles drawn as 5,334 past 70 m, the Regal's 152,046 as 6,849. A geometry of its own, not the chassis'
  shared: the game sets a geometry's materials up per atomic, its reflections toned down (x 0.25) each time.
- **Own wheels not a unit across** (17 vehicles): the game puts a wheel on its dummy and scales the dummy by the
  definition's wheel scale (`CAutomobile::PreRender`, the dummy's own scale dropped), which its physics takes for the
  wheel's size (the suspension lines); the shared wheel is a unit across. San Andreas' cars' wheels (modelled 0.66 to
  0.76 m), the 930's, the planes': drawn 30 % small and floating above the road (the Hydra's 9 cm under a physics wheel
  of 27); the Dodge Ram's (1.19): sunk into it. Each own wheel made a unit across (scaled about its dummy) and the wheel
  scale set to the size it is drawn at — as before for a wheel made to be scaled (0.8 to 1.3 across, the game's way),
  its own for one modelled at its real size (under 0.8) —: drawn as it was or at its size, rolling on the ground it is
  drawn on. A wheel far from the others' (the Dodge Ram's right rear: its rim modelled 1.3 m before it, under the body)
  taken out: the game gives its dummy a copy of the model's first wheel. (The left wheels: every model's are modelled as
  its right ones, the game turning them round — checked, none to change.)
- Not found: the Crown Victoria police's "large flat shape" of the first checks (its collision fits its body; the
  camera inside the car, before the collisions were fitted).

**The check** (`mods.py`, `vehicle_problems`): every added vehicle of a folder — a build, or the version folder it went
into — read as the game reads it (mods.dat's images, last first; its TEXDICTION and the game's generic dictionaries;
its collisions; vehicles.ide), its findings by family: files (a model, dictionary or collision not there), dictionary
(not read whole: its count, its device id), texture format (`Texture.problems`), missing texture (a material's or its
MatFX pass' texture in neither its dictionary nor the generic ones), vertices (not finite or past 50 m), mesh (an index
past the vertices, textured without UVs, a chunk past its parent), frames (its kind's wheels' dummies; a car's driver's door, or its handling's `HANDLING_NO_DOORS` — since 2026-12-01, "Planes" below), wheels (own
wheels not a unit across, one far from the others, left and right not facing), lod (no "_vlo", a part of more than 300
triangles drawn at every distance), paint (the game keeps a model's materials of its two paint colours in tables of
24 and 20 — the last a zero —, filled without a bound: `FindEditableMaterialList`; four vehicles are at 23), glass (an
opaque windscreen), collision (none; its box against the body's and the chassis' — a helicopter's rotors are body
parts), size (a dictionary past 4 MB, a model past 12 MB). `mods.py build`
runs it on its folder at its end and fails on any finding; on a folder already there:

    python3 -I tools/re3/mods.py check tools/re3/mods/vice-city-orthros.json --installers data/installers/vice-city-mods \
      --game data/games/vice-city/base --built <folder> --engine data/engines/<the version's release>

10 s for the 146. On the r23 build: 145 lod findings (27 vehicles), 51 missing textures (34), 36 wheels (17), 6 formats
(4), 1 vertices; after: none.

**Checked** (2026-11-30, a machine loaded by other projects, load 15 to 57): the folder
`data/installers/vice-city-mods/build/2026-11-30-r28-models` (main's recipe: the mods, the special vehicles, the more
cars, the weapons, Vice Extended's tuning) in a test server's copy of the version, engine plus-r28:
`--scenario freemods --mods-steps garage,drive` 12/13 in 1,435 s — the garage's 246 vehicles, the real cars' tab page by
page (the 930's card drawn, the 928 S textured, the 959 white as its first colour), the SA tab, the Dodge Ram (its far
model made, its right rear wheel the first's) made, driven and left, the 930 made and driven; its getting out, at
under a frame a second against a wall, ended after the check's tries (photographed out of it a moment later) —, and
`--scenario freesaves` alone 17/17 in 186 s; on the same recipe's build before the far models' change (the cards and near views the
same), 17/17 in 891 s: the real cars', SA, LCS, aircraft, VCS and Bully tabs, the 930 and the Alpha made, driven and
left; before, the same tabs and the San Andreas Alpha
on the installed folders (the Alpha's wheels 0.48 m in arches of 0.70), and after on the same recipe's first fixed
builds (the 928 S driven: its 14 textures; the Alpha: its wheels 0.70 m, on the ground). Photographs:
`data/proof/vice-city-mods-models-2026-11-30/` (`compare-*.png`: the Porsches' cards and the Alpha's wheels, before
and after). Not checked in the browser: a vehicle seen past 70 m (the seven far models: read back, drawn offline),
every one of the 146 driven.

**Weight**: 298.9 MB → 301.9 MB (+3.0 MB; compressed, what a player downloads more: +1.2 MB, in
`models/orthros/vehicles.img`, read as the game needs its models) — the 928 S' recovered textures (+1.46 MB, lightened
to 512 pixels as its dictionary is past 1.5 MB), the seven far models (+0.9 MB), the textures taken for the others, San
Andreas' environment maps in the generic dictionary (+131 KB).

#### Boats

The owner (2026-12-01): the boats of LibertyCity's Vice City category "Boats and motorboats" — and more good ones —,
added beside the game's twelve (its ten and Vice City Stories' Violator and Yola), none twice. `tools/re3/mods/boats.json`
(the recipe's `include`), made by the more cars' tool (`tools/re3/more_cars.py`: a fragment's `name` — its source and
files, `orthros-boats.col` —, its numbers' range `ids` — 7300 to 7399 —, its `extensions`; a boat's own handling line,
"% NAME" and its 14 figures, the mod's `boatLine` or its base's; `sound`; `dropUnused`; `frameAt`), from the archives in
`data/installers/vice-city-mods/libertycity-*` (their receipts; README "The folders of the session boats"). Thirteen,
the GARAGE's "Boats" tab (25 boats with the game's):

| Number | Model | Name (en / fr) | From (badge) | Made to replace | Handling, colours | Traffic, role |
|---|---|---|---|---|---|---|
| 7300 | speedgv | Pegassi Speeder | GTA V | speeder | its README's lines | leisure boats |
| 7301 | jetmaxgv | Shitzu Jetmax | GTA V | jetmax | its README's | leisure boats |
| 7302 | predgv | Police Predator / Predator de police | GTA V | predator | its README's | the Predator's role, patrols |
| 7303 | squalo4 | Grotti Squalo | GTA IV | squalo | its README's | leisure boats |
| 7304 | floater | Floater | GTA IV | dinghy | its README's | leisure boats |
| 7305 | dinghy4 | Nagasaki Dinghy | GTA IV | coastg | its README's | work boats |
| 7306 | reefer4 | Reefer | GTA IV | reefer | its README's ("Fishing boat") | work boats |
| 7307 | reefpol | Police Reefer / Reefer de police | Mod (Reefer Police Boat Pack, its "release style") | predator | the Reefer's, its pack's line | the Predator's role, patrols |
| 7308 | jetski | Jet-ski | Mod (Kawasaki Scooter, 2003) | dinghy | the Dinghy's, lighter and quicker; ridden astride | leisure boats |
| 7309 | yacht | Yacht | Mod | tropic | the Tropic's, 9 t | leisure boats |
| 7310 | cartagen | Cartagena Delight | Mod | tropic | the Tropic's, 8 t | leisure boats |
| 7311 | salaunch | Launch | SA (MVL) | — | its XML's | none (San Andreas' military launch) |
| 7312 | lcsferry | Ferry | LCS (MVL) | — | its XML's, 25.5 t | none |

PotatodeSal78's GTA V and GTA IV conversions (the first seven) give their handling, boat line and colours in their
README: taken as they are. Their textures share four 1024-pixel ones (`generic_detail2`…): each dictionary halved to 512
(DXT, mipmaps: the tool's rule past 1.5 MB). Each boat's collision is its mod's (the Launch's in its model), the Police
Reefer's the Predator's fitted to its body. Left out: the PS2 Predator and Reefer (the game's two, coloured as on the
PS2), Squalo 2.0 Beta (the game's Squalo with its beta textures) and the "GTA 4" Speeder (beside GTA V's: the same
boat), the 2004 ferry "Fähre" (beside LCS's), the Kraken submarine (its archive's inner zip is encrypted), the Bugatti Sang
Bleu speedboat (a solid RAR libarchive does not read; the mods' tools read every archive with it), the pack's two other
Police Reefers (its beta livery, and a coast guard one: the same boat). The pack's coast guard Reefer and the Fähre are
kept in the installers with the others compared.

`mods.py`'s check: a boat's collision is its hull's, its masts, arches and radars above it — the game's own: the
Marquis' 0.18 of its height, the Rio's 0.26, the Predator's 0.49 —: its height checked from 0.15, every other axis from
0.6 as before. The Police Reefer's `copnu` is nowhere (its far model untextured); the LCS ferry's dictionary carried a
car's textures too (wheels, badges), their small mipmaps ones the engine refuses: left out (`dropUnused`).

`revc-orthros-boats.patch` (2026-12-01) applies after `-plus-r37`'s thirty-eight patches (its tests' tree): the
models' numbers to 7400 (`config.h`'s `MODELINFOSIZE`, `mods.py`'s `MODEL_LIMIT`: the parachute at 7200, the boats at
7300; 8000 since `revc-orthros-parachute.patch`, after it); an added boat's engine sound its `sound`'s (`cAudioManager::ProcessBoatEngine` chose by the model: an added
boat — Vice City Stories' two too — had none); an added boat with the Predator's role plays its part (`CBoat`: its
chase of a wanted player, its guns, its radar — `VEHICLE_ROLE`) and patrols in its place one time in two
(`CCarCtrl::GenerateOneRandomCar`'s police boat: `PatrolModel`, asked of the streaming otherwise); a jet-ski — a boat
whose IDE's anims name a motorbike's riding group, `bikes` here — ridden astride as Orthros' quads are
(`OrthrosExtras::IsJetSki`, `QuadRiderAnims`/`QuadRiderDrive`: the riding pose, leaning into the turns; `CPed`'s boat
getting on and `AddInCarAnims`); its seat, made for a rider standing (0.7 m over the saddle), put on the saddle by the
tool (`frameAt`: `ped_frontseat` at 0, -0.6, 0.95).

The mods' folder: `build/2026-12-01-r38-boats/` (main's recipe at `-plus-r38`). Its weight: 324.6 MB → 348.0 MB
(+23.4 MB; compressed about +10.7 MB), all in `models/orthros/vehicles.img`, read as the game needs a boat — the two
yachts 7.3 and 5.0 MB of it raw (their models 4.1 and 3.9 MB), the seven GTA IV and V boats 1.1 to 1.7 MB each;
read at the start: their collisions (+63 KB) and data lines (a few KB). Checked on dev builds (scratch server,
SwiftShader, 1280 × 720) with that folder: `mmo-check --scenario freeboats` (the GARAGE's boats' tab, its 25 cards and
their pictures; the Pegassi Speeder, the Grotti Squalo and the jet-ski each made beside the player swimming off Ocean
Beach, boarded with the enter key, driven — 15, 19 and 10 km/h within the check's window at a frame or two a second —
and left; the jet-ski's rider astride, a motorbike's pose: one page a boat, a page's next boat met its last one's deck),
`--scenario modsvehicles --mods-car predgv` 7/7 (B makes the Police Predator, A sees it: model 7302), `freesaves`
17/17, `freepictures` 11/11 (the GARAGE's 263 pictures, the boats' among them, read back);
`data/proof/vice-city-boats-2026-12-01/`. Not checked in the browser: the police boats met in a chase (wanted at sea:
`PatrolModel` as the patrol cars', a model number read differently), the boats in the traffic (their IDE class, as
the game's), the sounds (headless: none heard), the other ten driven.

**Waterlines** (2026-12-01, the owner: "la plupart des bateaux buguent dans l'eau légèrement, y a de l'eau dedans,
comme s'ils étaient trop bas"). The game floats a boat by its collision box (`cBuoyancy::ProcessBuoyancyBoat`: nine
columns, each a share of the box's volume, `fBoatVolumeDistribution` and its per-model variants; the water's depth d
over the box's bottom where `sum((share * (d - (1 - share)))²) = 9 * height * percent / 100`, `nPercentSubmerged` the
handling's ninth field). Measured offline for every boat — `tools/re3/mods.py`'s `boat_waterline`, against the top of
its hull's sides (`boat_rim`) and its upward surfaces inside it —, the added ones float as the game's do: their sides
0.8 to 3 m over the water (the game's 0.4 to 2), their cockpits' floors under it, as the game's own are (the
Speeder's at -0.3 m, its water at 0.43). The game keeps the sea out of its boats by drawing, after each, a quad at its
deck that writes only depth (`CBoat::RenderWaterOutPolys`, `KeepWaterOutVertices`: the Speeder, Reefer, Predator,
Tropic, Rio, Dinghy, Coast Guard and Marquis, each its numbers); an added boat — Vice City Stories' two too — has
none, and the sea's translucent surface shows over its floor: photographed in the Police Reefer's cockpit and the
Yola's bow (`data/proof/vice-city-boats-waterline-2026-12-01/`; with the masks: `data/proof/vice-city-boats-mask-2026-12-01/`). Found besides: the jet-ski low (its 2003 collision
0.45 m under its hull: its sides 0.10 m over the water) — its handling's 16 % made 8 % (0.27 m); the Grotti Squalo
trimmed bow up (the game's Squalo too, less).

`mods.py`'s check (`vehicle_problems`, family `waterline`): an added boat whose sides stand under 0.25 m over the water
the game floats it at (the game's lowest, the Dinghy, 0.38) — the jet-ski's, until its fix. `mmo-check --scenario
freewaterline` (alone): each of `--mods-car` made on the sea off Ocean Beach at noon (`MMO_WEATHER=5`: the hurricane's
swell), photographed from above its side and level with the water from two sides by a fixed camera (`view`), as soon as
it has settled (the game deletes a boat left out of view); `freeboats` photographs each boat at cruising speed too.

**The sea kept out of the added boats** (the owner's word, 2026-12-01: "plus d'eau dans les coques"). `mods.py`'s
`boat_water_mask`, at the build, for every added boat (the mods' and Vice City Stories' two; any added later): its
hull cut `MASK_OVER_WATER` (0.3 m: the swell, the stern's squat, a boat's trim and roll — 0.15 left the Police Reefer's
low side wet) over its waterline — under its sides' top; lower, down to 0.1 m over it, when the outline there leaves
floors under the water uncovered that the outline 0.1 m over it covers: the Yola's transom, lower than its sides, cut
at 0.5 —, the cut filled where both its row's
and its column's outermost crossings enclose a 10 cm cell, one cell in from that outline: runs of cells written to
`data/orthros/vehicles.dat` (`watermask|model|height|cell|y:x left,x right;…`, lines under 512 characters). The outline
follows the hull's (an open stern is not closed): a stern well or swim platform under the water, open to the sea,
stays wet — the Nagasaki Dinghy's outboards' well (0.5 m²), the Cartagena Delight's platform (0.3 m²). The LCS ferry
gets none: its hull is not cut over its waterline (its sides start higher), no sea inside. `revc-orthros-boats-waterline.patch`
(after `-plus-r43`'s forty-four patches): `OrthrosMods::GetWaterMask` reads those lines, `CBoat::RenderWaterOutPolys`
draws an added boat's runs where the game's switch has no quad of its model — the same render states, depth only, the
same two paths (the boat's own drawing; `CRenderer::RenderTransparentWater`'s stencil with `NEW_RENDERER`); the game's
boats keep their quads. Its limit, the game's quads' too: what is drawn after the boat behind its mask (a rider's legs
in a cockpit lower than it, seen from above) is hidden. `mods.py`'s check: an added boat whose hull is cut over its
waterline without a mask, a mask under its water, or floors under the water not under it past 1 m² (family
`watermask`).

#### Houses and interiors

The owner (2026-12-01): every house and interior of the listed mods, already bought in the free mode. Those mods are
CLEO scripts with buildings: what their scripts did on Windows — a door that takes the player into a room, a property
bought, a game saved in it — is done by the engine from data (`revc-orthros-places.patch`, `src/extras/orthros_places.h/.cpp`,
under `ORTHROS_EXTRAS`), never a place named in the code; their buildings are files of the version laid by the mods'
mechanism above. `main.scm` is never replaced: the free mode and the shared world start from it.

**The data**: `data/orthros/places.dat` (UTF-8, `|`-separated, written by `tools/re3/places.py` from the recipe's fragment
`tools/re3/mods/places.json`) — a `place` (its id, kind — `safehouse`, `interior`, `shop` —, English and French names, its
sprite on the maps, where the teleport puts the player outside and his heading, its story price — 0: open —, the mod it
comes from), then its `door`s (a position, a radius, the area it is in — the main map 0 or an interior's —, where it takes
the player, his heading, the area there, whether that side is indoors), `save` points (the pickup's place and area, where
the player is put beside it, his heading), `sale` signs, `blip`s (a radar sprite, the game's own: `RADAR_SPRITE_SAVE` for
a safe house) and `food` counters (a price; 0: the missing health in dollars, as Washington Pizza's script charged).
The positions are the mods' scripts': Extended Features ships its CLEO sources (`CLEO/*.txt`); the others' compiled
scripts are read with `tools/re3/scm.py` (Vice City's commands from reVC's own table — `src/control/ScriptCommands.h`,
`ScriptDebug.cpp` —, CLEO 2's added; nothing run).

**In the game** (`OrthrosPlaces::Process`, once a frame):

- a door is the game's pink sphere marker (the scripts' `ADD_SPHERE`), drawn within 80 m in the area it is in; the
  player on foot, in control, who stops in it goes through: a fade, the area of the other side made the one drawn (as
  the game's `SET_AREA_VISIBLE`: `CGame::currArea`, `CStreaming::RemoveBuildingsNotInArea`), its scene loaded, the player
  put down facing the script's heading, the camera behind, the rubbish hidden indoors; he must step 1.5 m away before a
  door, a save point or a counter takes him again. In the story a mission's player is kept out of the places (their way
  out always open). Most of Extended Features' rooms are on the main map (area 0), under the ground or in a building's
  shell, as the mod placed them; Scrat's doors open the game's own cutscene interiors (their areas: Rosenberg's office 6,
  the V-Rock studio 9, the concert hall 8, the bank 3, the print works 18, the Greasy Chopper 11, a police station 12),
  the Aloha bar Extended Features' area 17, its golf club 3;
- a save point is the game's save pickup (`pickupsave`, turning and glowing as a pickup — `CPickups::DoPickUpEffects`,
  which now takes an object without a pickup behind it); walked into, the player is put beside it and the game's save
  screen opened, as a safe house's script does (`ACTIVATE_SAVE_MENU`): a free game's saves in the free mode, the story's
  in the story (six hours pass, as at the game's safe houses). Never in a shared world (no saves there);
- in the story an unbought safe house has the game's "for sale" sign (`property_fsale`): the Action key (E) buys it for
  the mod's price, the game's property rules (not on a mission, the money there); its door, save point and icon appear;
- the icons: each place's `blip` drawn by the radar (a short-range blip: within the radar) and the pause menu's map
  (`CRadar::DrawBlips` → `OrthrosPlaces::DrawBlips`), the game's own sprites — not blips of the game's: none of this goes
  into a save;
- the teleport's map (9, `mmo_social.cpp`): the mods' safe houses after the game's in "Safehouses", the other places in
  "Places" (the game's square blip, pink as the doors' markers: `orthros_map`'s sprite -1), each with its name and the
  game's zone it is in; `teleport <n>` keeps the game's 17 numbers, the mods' after them (17 + their order in places.dat).

The pickups' models are temporary objects made within 90 m (never saved; taken back by the game, they are made again).
The buildings: `data/orthros/places.ide` (their definitions, numbered from 7500 by the tool), `models/orthros/places.col`
(their collisions, by name from the mod's COL files), both in `mods.dat` (`IDE`, `COLFILE 0`), and `data/orthros/places.ipl`
loaded once the game's level is (`SCENE`, Orthros' own line of `mods.dat`: an `IPL` line there would start the streaming
before the game's definitions — `CFileLoader::LoadLevel`'s first IPL does —; `OrthrosMods::LoadScenes`); their models and
dictionaries in the `world` image, a dictionary over 1 MB lightened (512 pixels, DXT with mipmaps, its uncompressed
textures compressed). Their numbers, 7500 - 7799, are under the 8,000 models the parachute's patch made room for. Limits
raised (config.h): `SIMPLEMODELSIZE` +500, `TXDSTORESIZE` +300, `NUMBUILDINGS` 7,000 → 8,000, `NUMCOLMODELS` 5,000 → 5,600, `NUMDUMMIES` 2,340 → 2,600 (the game's map uses them
to the last: the rooms' furniture of the game's — chairs, tables — are its dynamic objects, placed as dummies; a full pool
now leaves an instance out instead of crashing the load, `CFileLoader::LoadObjectInstance`), `NUMVISIBLEENTITIES`
2,000 → 4,000; `orthros_map`'s markers 32 → 128. The visible entities' list had no bound (`CRenderer::InsertEntityIntoList`):
at Orthros' draw distance (3) Downtown nearly filled it, and the rooms made it overflow into the offscreen list, whose
`PreRender` then called a null pointer — the game stopped as soon as the player walked by the police station; the list
is bounded now (an entity past it not drawn that frame). And `CFileLoader::LoadCollisionFile` (a `COLFILE` line) read
each entry into `work_buff`, 55,000 bytes, unchecked: the game's own all fit, but the rooms' collisions take up to
63,468 bytes (the airport hotel's lobby, the butcher's, the restaurant, the police station, the theatre) — read past
it, over the statics after it (`main.cpp`'s, then `re3.cpp`'s INI settings): the game stopped when the pause menu
closed and wrote them (`SaveINISettings`, "memory access out of bounds"). An entry larger than the buffer is now read
into one of its size.

**The story, the free mode, the shared world**: in a free game and a shared world every place is bought. The story buys
the safe houses with a price (Extended Features' 16, Marina Sands'), the others open from the start (Extended Features'
four without a sign — Lance's apartment, the rooftop, the construction tower's top, the airport hotel's room —, the
Easter egg's room, every interior). What a story bought is written beside its save (`<save file>.places`, one place id a
line, written by `C_PcSave::SaveSlot` — the quick saves and the autosave too —, deleted with its slot, read when it is
loaded): the save's format is untouched, the game completed at 100 % and every older save load as before (nothing bought
in them). In the shared world a door changes the player's area as the game's interiors do: his state carries it
(`mmo_players.cpp`: the others hide his copy in another area, and the discontinuity — an area changed, a move of more than
20 m — makes them snap him across instead of sliding); an area-0 room under the ground is simply a place far below the
street. Nothing else is replicated: each player's doors are his own.

**What is installed** (`tools/re3/mods/places.json`; archives in `data/installers/vice-city-mods/`, a folder each with its
`receipt.json`):

- **Vice City Extended Features** v0.9.9.1 (bibidibabidibu; its interiors partly BlackStallionDX's; ModDB, the RAR 5
  self-extracting archive read with bsdtar — three of its 4,897 files are unreadable to libarchive, none of them used):
  its 11 new interiors — the Downtown police station, the Ocean Bar, the airport hotel's lobby, the Aloha bar, Mercedes'
  house, the record shop, the cigar shop, the theatre, the golf club, the butcher's, and Scarface's house (a safe house) —;
  its 16 safe houses for sale (Avery's house under the street, the docks apartment, the Washington hotel room, the Little
  Havana house and apartment, the North Point hotel room — its rooms linked by their own doors —, the Ocean Beach and
  Oceanic hotel rooms, the Vice Point flat, apartment 3C, the Standing Vice Point suite, Scarface's house, the Starfish
  Island house, the Washington Beach penthouse; Oleta's and the Everglades' are on its new islands: left out with them)
  and four it hides (Lance's apartment, a rooftop apartment, the construction tower's top, the airport hotel's room).
  Left out: its gang wars and its empire (the owner), its people in the rooms (its scripts' actors), its diamond markers
  (the game's pink markers instead); its new islands and their two safe houses came after ("The islands" below);
- **Enterable Places** (Kurtis, GTAinside): Washington Mall's staircase, the Ocean Beach stilt houses, the North Point
  Mall bookstore, Howlin' Pete's, the Downtown car showroom — buildings of the game opened: their models over the game's
  and their collisions merged entry by entry into the game's archives (`tools/re3/places.py`: a mod's changed entries —
  their geometry compared, not their bytes: each mod's archive is another tool's export — over the game's; Enterable
  Places' and Washington Pizza's `washintn.col` merged); in "Places" of the teleport's map;
- **the cutscenes' interiors** (Scrat's "Interiors", GameModding): seven doors into the game's own interiors;
- **Buy New Safe House** (NotThatRedGuy, gtaall): the Marina Sands Hotel, $65,000 in the story (its sign moved 4 m from
  the mod's spot, which Extended Features' Washington hotel door takes); **Easter Egg Safehouse** (Faizan Gaming,
  LibertyCity, password `libertycity`): the room of the game's easter egg on a Downtown roof, a save point in it;
- **Washington Pizza** (Orto Dogge, LibertyCity): the beta pizzeria restored (its model, dictionary, collision, and two
  cull zones of its `cull.ipl` — the game's with its lines —), its counter a `food` place (health back, the missing health
  in dollars); its seller, voices and Pizza Boy left out.

**Weight** (the build `data/installers/vice-city-mods/build/2026-12-01-r41-places3`, against the r41 recipe's): +68.7 MB,
about 32 MB compressed — the rooms' models and dictionaries in `models/orthros/world.img` (read as the game needs them;
Extended Features' dictionaries lightened to 512 pixels and cut to the textures the rooms' models name: its shared
`int_pack.txd` keeps 23 of its 192), `models/orthros/places.col` (1.26 MB, 0.5 MB compressed: read at the start, every
room's collision), the data files a few tens of KB. This folder needs the engine with `revc-orthros-places.patch`: an
older engine has no room for its buildings' definitions and dictionaries (`SIMPLEMODELSIZE`, `TXDSTORESIZE`: r39's stops
in `CStreaming::Init2`) and reads neither its scene nor `places.dat`: install both together.

**Checks** (`tools/re3/mmo-check.mjs`, a test server's copy of the version, 2026-12-01, a machine shared with heavy jobs
of other projects — load 7 to 27, a frame every 1 to 5 s, and Chrome tabs killed by earlyoom when they took the
server's memory):
`--scenario freeplaces` — alone, the free mode: `places.dat` read, every place bought; for each of `PLACES` its first
door gone through (the player put where the mod's script puts one who comes out, facing it, W held — at that frame
rate the doors were taken with `placedoor`, the player put in them —), the room photographed at eye height
(`view`, from the door's landing the way it turns the player), out by the door nearest (`placenear`); the places without
doors photographed; Washington Pizza's counter (`placehealth`, then walked into); a new safe house's save point walked
into — the game's save screen —, the game saved there, the page reloaded, "Continue": the player in that room; its icon
on the radar and the pause menu's map (`radarBlips`, `menuBlips`); the teleport's map with the places. `--scenario
places` — two players in the shared world (`--admins`): A goes through the door of Rosenberg's office (area 6) — B,
5 m away, sees A's area 6 and A's copy hidden —, and out — B sees A by the door. Test commands (orthros_places.h):
`placeat`, `placedoor`, `placenear`, `placein`, `placeowned`, `placehealth`; the debug state's `places` (doors gone
through, saves opened, signs bought, meals; the area; why the player may not go through a door now).
Passed on `-plus-r41` + this patch and the folder `2026-12-01-r41-places3`: `freeplaces` 19/19 in 811 s (Rosenberg's
office and the Marina Sands Hotel in and out, the places without doors, the counter — health 120 back to 200, paid —,
the docks apartment's save point: saved, reloaded, "Continue" in the room, its icon on the radar, 20 on the pause menu's
map, the teleport's map with 60 markers: the game's 17 and the 43 places), `freesaves` 18/18 in 229 s (a save from the
pause menu, kept, reloaded); `places` 9/9 in 207 s (the same engine, the folder before its textures' fix). Earlier runs
(the same scenario, `PLACES` changed): Extended Features' Downtown police station, docks apartment and Avery's house
under the street, the Easter egg's room, each in and out. Photographs: `data/proof/vice-city-places-2026-12-01/`. Found
and fixed on the way: the
game's dummies' pool full (its map uses them to the last: the rooms' chairs and tables are dynamic objects of the game's,
`NUMDUMMIES`), the visible entities' list without a bound (above), the save points' objects as temporary objects (the
game's managers took them back between the render lists: mission objects now, let go before each save), the ground
test under the rooms' floors (above: the doors no longer ask the player not to be "in the air"), `work_buff` (above),
and DXT pictures whose sides are not multiples of 4: the lightening halved Mercedes' house's 868 x 564 walls to
434 x 282 and compressed them — WebGL refuses them, and librw's conversion for WebGL (`d3d_to_gl3`: a level allocated
as width / 2 x height for DXT1, `flipDXT` writing whole 4 x 4 blocks) wrote past each one over the heap: `malloc`
failed at the next scene loaded. `rwfiles.texture_resized` now makes a compressed texture's sides powers of two
(`pow2_sides`, `texture_fixed`'s rule), and `places.py` remakes the textures `Texture.problems` finds in the rooms'
dictionaries (Scarface's house's 4, Mercedes' 8), as the mods' vehicles' are. librw itself still overruns on such a
picture (any game's or mod's): its fix (`gl3::getLevelSize` in 4 x 4 blocks for a compressed raster) belongs in a
patch of `vendor/librw`, not made here.

#### Planes

The owner (2026-12-01): "J'aimerais un peu plus d'avions aussi si possible, si y a des mods sympas." Six planes added
beside the game's Skimmer and the special vehicles' biplane, Shamal, Hydra and Dodo (above), none twice:
`tools/re3/mods/planes.json` (the recipe's `include`), made by the more cars' tool (`tools/re3/more_cars.py`, numbers
7700 to 7799), from the archives in `data/installers/vice-city-mods/` (their receipts). They fly as the special
vehicles do — nothing of a plane is told by its model (`revc-orthros-special-vehicles.patch`): a handling line with
`HANDLING_IS_PLANE` (and `HANDLING_ORTHROS_JET`, `HANDLING_ORTHROS_ARMED`), a flying line (`$`, its 18 figures — the
fragment's `handling.fly`) —, so no engine change: the GARAGE's planes' tab, the keyboard's and the mouse's flight, the
propellers, ailerons, elevators and rudders turned by their frames' names, the rockets and guns of an armed one, the
engine's sound (a propeller's the Skimmer's, a jet's the airliners'), the place found ahead of the player, the
parachute when jumping out, the copy another player sees fly (`mmo_entities.cpp`, shared twice as far) are theirs.

| Number | Model | Name (en / fr) | From (badge) | Archive | What it is |
|---|---|---|---|---|---|
| 7700 | rustler | Rustler | SA | gtagarage 22154 (MW_29's MVL conversion) | San Andreas' fighter (a P-51 Mustang): propeller, armed (rockets on fire, guns on the handbrake key in the air), its small tail wheel steering |
| 7701 | cropdust | Cropduster | SA | gtagarage 22629 (ken rosenberg1234) | San Andreas' crop-dusting biplane: propeller, tail wheel |
| 7702 | beagle | Beagle | SA | gtagarage 28562 (CJV, its "taxi" 1.1) | San Andreas' twin-propeller commuter (an Islander): two propellers, nose wheel |
| 7703 | nevada | Nevada | SA | gtagarage 28610 (CJV) | San Andreas' twin-engined airliner (a DC-3): two propellers, tail wheel |
| 7704 | airliner | Airliner / Avion de ligne | Mod | gtagarage 28747 (pinospin's MVL vehicle of it) | Vice City's own airliner (`airtrain`, the trijet over Escobar International), made a vehicle: a jet, 50 m long |
| 7705 | lazer | P-996 Lazer | GTA V | gtaall 211237 (Ahmed Bebo EGYPT) | GTA V's fighter jet: a jet, armed |

What the tool does to them (its entries' options, `more_cars.py`'s docstring): San Andreas' rips (the Cropduster,
Beagle and Nevada) get Vice City's part names (`sa`: their parts drawn by detail, their own low details past 70 m);
their blurred propeller discs (`moving_prop`, which San Andreas shows instead of the blades once they turn fast) left
out — the engine turns every propeller part, the blades alone then (`dropParts`, and the geometries no part draws any
more); a plane's tail or nose wheel smaller than its main gear's (`smallWheels`): the game rolls every wheel on one size,
the definition's wheel scale (the main gear's), and draws a dummy's own wheel scaled by it — the small wheel modelled at
its size (a copy of the main gear's made that size, centred, for the rips that had one wheel for all), its dummy raised
by the two radii's difference and the wheel lowered under it by as much: the tail rests where the model has it, its
small wheel on the ground, under its strut (the Rustler's tail wheel 0.33 m under 0.66 m mains, the Cropduster's 0.26
under 0.53, the Nevada's 0.45 under 1.02); `rwfiles.normalise_wheels`
and the build's check measure a plane's wheels against its own axle's (`wheel_reference`, `axles`: the handling's plane
flag), a car's as before. The airliner's two gear frames given a car's four wheel dummies and a seat (`addFrames`), its
gear drawn as modelled — named "wheel…", the engine hides the generic wheels of a plane with its own (`HideGenericWheels`);
the Lazer's dummies put where its gear's wheels are (`frameAt`: a GTA V rip's were scattered), its gear mesh named "wheels…"
for the same reason, its broken far model (textured without UVs) left out for the build's. Collisions: the Rustler's
and the airliner's their mods', the rips' their embedded San Andreas ones, the Lazer's the special vehicles' Hydra's
fitted to it (`colFrom`: the Skimmer's floats it was made to replace have nothing of a jet); the airliner's gear spheres
raised off the ground (`colFloor`: a sphere on the ground scrapes, the wheels carry it). The San Andreas textures every vehicle shares there (`vehiclegeneric256`,
`vehicletyres128`) are the more cars' generic dictionary's.

Doors: getting out of the first Lazer built ended the engine (memory out of bounds in `CAutomobile::OpenDoor`): a ped
getting in or out opens the door of its seat, whose frame the engine reads without a check — the game's cars all have
them. A car without door frames must say so in its handling, `HANDLING_NO_DOORS` (0x10: its doors missing, never
opened, as the special vehicles' biplane and quad): the Lazer's and the airliner's have it. `mods.py`'s
check (`vehicle_problems`, family `frames`) now refuses a car without a driver's door (`door_lf_dummy`) whose handling
lacks it — it found one more among the 163 added before: the more cars' Chevrolet Step Van (an ice cream van without
door frames: getting in would have ended the engine), its handling `HANDLING_NO_DOORS` since (`more-cars.json`).

The flying lines: the special vehicles' (the Dodo's for a propeller, the Shamal's and the Hydra's for a jet) with each
plane's top speed (`fThrustFallOff`), climb and roll, and the pitch and yaw scaled by its length — the engine applies
them, and the stabilities, at the tail (its collision's back), so a long plane turns faster for the same figure and is
damped as the cube of its length: the airliner's pitch figure a fifth of the Dodo's, its yaw half, its stabilities a
fifth, a slow roll (35-45° a second at full stick): a heavy jet's feel, and no oscillation of the
engine's steps. Their handling lines are the special vehicles' with their mass and centre of mass (behind the
nose wheel and ahead of the main gear: a tricycle stands, a tail-dragger rests on its tail).

The big ones and the GARAGE: a plane is put ahead of the player where its whole shape is clear (`ClearPlaceAhead`, its
collision's box sampled every 2.5 m, up to 50 m ahead, straight then turned 45° and 90°) — the airliner's 32 × 49 m
finds room on a runway, an airfield, a beach or a large car park; in town, none: "No room ahead for
that plane: try in an open place" / "Pas assez de place devant vous pour cet avion…" (the engine's, unchanged), nothing
made. The chase camera's distance grows with the collision's length behind a vehicle's middle (twice it, as San
Andreas': `Process_FollowCar_SA`): the big ones are followed from farther.

**Checked** (2026-12-01; a test server's copy of the version, headless Chromium with SwiftShader, `--discard` but for the
photographs, a machine loaded by other projects — load 20 to 60, 0 to 46 frames a second): `mmo-check --scenario
freeplanes` (each plane out of the GARAGE on the long runway — `garagespawn` —, the keys and the mouse, full throttle,
take-off past 130 km/h and climb; the first of a run landed again by the flown approach, the others banked and filmed;
the last, the Hydra, rising and firing): on `-plus-r41` with the seven planes' first folder, the Rustler, Nevada, Lazer
and Hydra 15/16 (the Rustler landed — touchdown at 124 km/h, stopped whole, 969/1000, upright —; getting out of the
Lazer in flight ended the engine: the doors above, the Hydra's check after it failed), then with the doors right the
Cropduster, Beagle, airliner, Il-76, Lazer and Hydra 21/22 (the Cropduster landed at 112 km/h, 1000/1000; the Beagle,
the airliner — 137 km/h on the runway, 167 at 30 m — and the Lazer banked and filmed; out of the Lazer in flight, the
parachute's; the Il-76's take-off failed: left out, above); on `-plus-r42` with this recipe's folder, the Cropduster
again (landed at 58 km/h, 942/1000) and the Il-76's placing (no room four times); `--scenario planes --planes nevada`
7/7 (two players: B beside the runway sees A's Nevada fly — 41 frames of its copy at 128 km/h, no step 2 m off its
speed, none backwards, 1.5 m at most); with the airliner 6/7 (B's copy drawn — filmed high above him — but its 40
frames not counted before it climbed out of B's range at a few frames a second); `--scenario freemods --mods-steps
garage --mods-vehicles 169 --mods-tabs 17` 6/6 at 1280 × 720 (the GARAGE's 269 vehicles, the planes' tab: eleven cards,
the six new ones among the Skimmer and the special vehicles, every picture made, photographed); and on `-plus-r43`, `freesaves` 17/17. Photographs,
clips and each run's checks: `data/proof/vice-city-more-planes-2026-12-01/` (with the candidates and the built models
drawn offline by a scratch renderer). Not checked in the browser: the Beagle's, Nevada's, airliner's and Lazer's
landings (a run's first plane lands), the Rustler's and the Lazer's rockets and guns (the Hydra's mechanism, its own
checks), the sounds (headless), the far models past 70 m.

**Weight** (what a player downloads more, in `models/orthros/vehicles.img`, read as the game needs a plane): 6.5 MB raw,
about 2.1 MB compressed — the Lazer 4.1 (1.45; its rip's 43,000 triangles), the Nevada 1.2 (its 1,496 × 648 decals; 0.1
compressed), the others 0.2 to 0.45 each —; read at the start: their collisions (+8 KB) and data lines. The folder:
`data/installers/vice-city-mods/build/2026-12-01-r43-planes/` (main's recipe at `-plus-r43`, these planes in it).

Left out (the archives compared kept in the installers too, their receipts saying so; README "more-planes"):
- San Andreas' Stuntplane, AT-400 and Andromada: no Vice City conversion found (LibertyCity's, gtaall's, GTAInside's
  and gtagarage's Vice City plane categories, the [MVL] Vehicle Pack (SA) — its only planes the Dodo and Hydra
  already there); San Andreas' own replacements for them are San Andreas mods, not taken. The airliner is the big
  plane.
- The Ilyushin Il-76TD-90VD (LibertyCity 110673, made to replace the airliner; its archive kept in the installers):
  built and tried — its wheel dummies put on its wheels (3.7 m above them in the mod, an object's; left and right
  swapped), a seat, `HANDLING_NO_DOORS`, the airliner's collision fitted —, but a 57 × 53 m box: on the long runway's
  north end the GARAGE found it room in one check of five (a game already long at the airport), never in the others
  (three fresh games, the GARAGE asked again; why, its state does not tell: only the places tried); and its one
  take-off left the runway below 130 km/h, the player out of it at 101 m. A 76,000-triangle model too (3.7 MB, its wheels 7,900 each). Not kept; a
  big plane that is placed by its own collision rather than its box would be an engine change.
- Duplicates: the [MVL] Vehicle Pack's Dodo and Hydra, GTA V's Hydra (gtaall 211236), the "drivable" and MVL Learjets
  (the Shamal's kind; the MVL one 303 MB), the Dead Dodo and the GTA III Dodos, the Boeing 737 (LibertyCity 90298: a
  second airliner, beside Vice City's own), the beta Shamal and Vice City's static Shamal.
- No landing gear — models made to replace the Skimmer, a seaplane, or the airliner as a scenery object: Ahmed Bebo
  EGYPT's jets (C-130, A-10, F-14, F-15, Mirage 2000, MiG-29s, Su-24/25/30/35, F-35, Eurofighter…: a boat's hierarchy,
  floats, one mesh), howdo's (Chipmunk T10 — 32,000 triangles and 9.4 MB of uncompressed textures —, Zero, Su-27, F-22,
  Sea Vixen, Gladiator, An-28: one mesh, no wheels), the PZL-104 Wilga and the Spitfire Mk IX (Skimmer replacements of
  2004-2008), the Mosquito.
- Not planes: blimps, the flying saucer, the sleigh, the X-wing and other film craft; helicopters (asked out of scope):
  none missing that would be worth it but perhaps San Andreas' Cargobob (LibertyCity 56939) or GTA IV's Annihilator
  (115170), not taken.

#### The islands

The owner (2026-12-01: "oui, je veux tout ça"): the new lands of **Extended Features** v0.9.9.1 (bibidibabidibu; its
modloader's `newIsland` and `guncayisland`) made part of the city and alive — their buildings, their traffic and
pedestrians, their names, their two safe houses, the map. `tools/re3/islands.py` (its fragment
`tools/re3/mods/islands.json`) makes them from the archive as downloaded, nothing in it run; the engine reads them as data
(`revc-orthros-islands.patch`, `src/extras/orthros_zones.h/.cpp` under `ORTHROS_EXTRAS`): no island, zone or road is
named in the code.

**The lands** (their instances' boxes in the recipe): **Oleta**, the long island north of Downtown and Vice Point (2.3 km,
its roads paved with `dockpave_256cc`, dirt tracks, parks, a sports ground, a railway, a scrapyard — 4,736 instances),
joined to Downtown's north by a road bridge and to Vice Point's north by a long curved one; **Brooks Town**, a rural island
west of Little Haiti (dirt roads, cabins, trailers), its bridge landing at the airport's north; **the Everglades**, a small
town south-west of the docks (a grid of streets, houses, a hut on an islet — the safe house), its bridge landing on the
docks' service road; **Gun Cay**, an island of sand and grass north-east of Vice Point (bunkers, wrecks, a lighthouse),
reached by boat or air; **the Leaf Links estate**, a private island west of the golf club (a mansion, its loop road), its
bridge landing on the golf course (the four Leaf Links models and the road the mod changed for it, and their collisions'
changed entries, laid over the game's). And 61 stunt ramps the mod hangs 2,700 to 4,400 m up, kept as they are.

**What the tool makes** (5,324 instances, 180 models numbered 8000 to 8179):

- `data/orthros/islands.ide` — the models' definitions renumbered in the order of the mod's numbers (one file: a LOD and
  the model it stands for are matched by name within it, `CSimpleModelInfo::FindRelatedModel`), their 56 lights
  (`2dfx`); the LODs' distances within 2,000 m (`lodDistance`: past it a LOD is loaded at the start and kept,
  `CEntity::SetupBigBuilding`; within it the game streams it as its own);
- `data/orthros/islands.ipl` — the instances (a `SCENE` of mods.dat, as the places') and the islands' paths (its `path`
  section, below);
- the image's files (`world.img`): the models, their dictionaries (cut to the textures the models name, lightened past
  1 MB as the places'; `everglades_grnd`'s texture whose sides were not multiples of 4 made again), one collision file an
  island (`orth_oleta.col`… — streamed by the game as its own, `CColStore`: read when the player is on that island, never at
  the start), Leaf Links' changed models and `golf.col`, and the radar tiles the islands are on (below);
- `data/orthros/islands.dat` — the zones, the joins and the switched-off nodes (below), the pause menu map's extent;
  `data/orthros/places-islands.dat` — the two safe houses; texts in `data/orthros/text.dat` (`texts`: the zones' names).

The mod's archive, read with care: its "unreadable" wall (`golf_newland_walls.dff`, the estate's) is whole — libarchive
reports a block checksum error and stops there, but the bytes it wrote have the CRC32 the archive's own headers record
(`islands.Archive`: every file extracted is checked against them; the wall taken alone, `recover`). The island needs two
other parts of Extended Features: Miami Vibe's dictionary of Brooks Town's bridge (`apN_stuff`) and its grass's model
(`grspt`: the 2,002 patches of grass Oleta's IPL places by the number Miami Vibe's big grass patch gives it, 5177).
`islandtropbd` (the hut, ported from San Andreas) has its game's surface 79: made the game's wood (`surfaces`).

**The water**: the sea is one level, 6 m (`waterpro.dat`); every island's dry ground is above it — only its shores go
under, and one basin in Oleta's west (1,476 m², down to -9 m), which the sea's level fills as a pond. Nothing changed.

**The paths** (`tools/re3/islands_paths.py`, from the geometry — no path drawn by hand):

1. the islands' ground seen from above, on a 1 m grid: every triangle of their models facing up (their BinMesh, what the
   engine draws — Extended Features' triangle lists give every triangle the first material), placed as the IPL places it,
   the topmost of each cell kept with its texture's class (`textures`: road, track, walk, grass, sand, other ground — a
   texture of none is not ground: roofs, trees), and their collisions' faces facing up with their surface (tarmac: a road
   whatever its texture); the game's own land near them too (for the boats);
2. the roads: the road and track cells, closed and opened (their markings, specks), parts under 400 m² left out; their
   centre lines (a thinning, Zhang-Suen), a graph of them — its junctions and ends; the thinned diagonals' staircase
   cells, false junctions every few metres, merged into their line; spurs under 14 m cut —, each line resampled every
   20 m; a node's lanes from the road's width there (one each way, two from 15 m), a dirt track's speed the slow one;
3. the walks: the walkable cells (ground classes, a collision under them, above the sea, no roof 2 m above) within 5 m of a
   road — the sidewalks, both sides — and every walk-class cell (plazas, paths); their centre lines every 14 m; a road
   crossing every 90 m between the two sides; on Gun Cay (no road, `trails`) a trail 12 m inside its dry land;
4. the boats: a ring 35 to 41 m offshore around each island (from any land: the island's and the game's), nodes every
   40 m at the sea's level. The game's boats' routes crossed waters that are land now (its northern loop runs where Oleta
   is): its 60 nodes within 25 m of an island's land are switched off (`disable`, again after a save is loaded) and each
   node left that was linked to one of them joined to the nearest ring — a way round the island;
5. the city: a road's or a walk's end within 70 m (car) or 45 m (pedestrian) of a node of the game's — a bridge's end —
   joined to it (the Everglades' cars 130 m: their bridge lands on a service road of the docks the game gives
   pedestrians only, their cars join the airport's road across the open apron);
6. written as the game's paths.ipl is: groups of 12 — internal nodes chained, external nodes after them; a group's chain
   ten nodes at most, a junction (or a node with joins) a group of its own, two groups linked by a pair of external
   nodes at the middle of the link, each attached to its own node. The engine pairs two external nodes within a metre
   (`CPathFind::PreparePathDataForType`): the tool simulates its pairing on what it made — every external node with the one
   it was made for, none a metre from one of the game's — and refuses to build otherwise. A join to the city is an
   external node in the island's group and a record (`join` in islands.dat): the engine adds the game's node's external
   there where it pairs them, so the game's paths.ipl is untouched and its nodes keep their order.

Made: 744 car nodes (14.7 km of roads, 204 groups), 1,906 pedestrians' (29.1 km of walks, 652 groups, 59 road
crossings), 299 boats' (11.2 km, 73 groups); 28 joins to the city — Oleta's two bridges by car (6 with Brooks Town's, the
Everglades' and the estate's) and on foot (5), 17 boats' routes; 60 of the game's boats' nodes switched off. Pictures of
each island's paths: `ORTHROS_ISLANDS_PICTURES=<dir>` (`data/proof/vice-city-islands-2026-12-01/islands-paths-*.png`).

**The population**: a zone of the islands' (`zone` lines: boxes over each island's land, from its ground cells, 32 m
apart) names a game's information zone (`like`) whose people and cars it has, as the story sets them day and night —
Oleta Vice Point's north (`Tour1`), Brooks Town the airport its bridge lands at (`Airport`: not Little Haiti across the
water, a gang's zone — its Haitians, hostile in the game completed at 100 %, killed the player there in a check), the
Everglades the docks (`Docks`), Gun Cay
the beach (`beach1`), the estate Vice Point's villas (`Rich1`: the golf club across its bridge empties at night): `CTheZones::GetZoneInfo` takes that zone's there (the
scripts' `IS_PLAYER_IN_INFO_ZONE` still sees the game's zones). The game's zones are saved whole (`CTheZones::SaveAllZones`): the islands' are not added to them — data only, the
saves' format untouched. The traffic and the pedestrians are then the game's own, on the islands' paths (their nodes
spawn and lead them as the city's); in a shared world they are replicated as the city's (owned by one player, copies on
the others).

**The names**: entering an island shows its name as the game shows a district's (`CPlaceName`: the islands' zones are
navigation zones of their own, `CTheZones::FindSmallestNavigationZoneForPosition`), and the teleport's and the
inventory's places tell it — Oleta, Brooks Town, Everglades, Gun Cay, Leaf Links Estate / Domaine de Leaf Links.

**The safe houses** (Extended Features' `oletaHouse.txt`, `saveEverglades.txt`): Oleta's house ($5,000 in the story) and
the Everglades' hut on its islet ($5,500): their save points, "for sale" signs and icons as the places' (mods.dat's
`PLACES` file after places.dat: bought in the free mode, for sale in the story, open in a shared world); the teleport's
map lists them after the 43 places.

**The map, the game's own** (`tools/re3/islands_map.py`): the islands painted on the game's pictures from above, from
their geometry, in the game's own colours (its tiles' most common: the roads black, the buildings white — a collision's
face 2.5 m over the ground —, the paved ground grey, the grass green, the sand pale yellow; the sea left as it is) — the
radar's 20 tiles they are on (`radarNN.txd` in the image, only the 4 x 4 blocks with a painted pixel encoded again: every
other block the game's bytes) and the pause menu's map (`models/fronten2.txd`), which the teleport's (9) and the
inventory's (Tab) maps are. That map covered x -2220 to 1377 and y 1667 to -1908: Oleta, Gun Cay and the Everglades'
south are past it. Its pictures are grown to x -2220 to 1714 and y 1974 to -1936 — the game's pixels kept at their own
scale and place, the sea beyond transparent as the game's, cut again in 3 x 3 pictures of 280 (DXT5) — and the engine's
transform follows the extent `menumap` gives (`MENU_MAP_*` made variables: the game's constants without it). The safe
houses' icons are the game's.

**Limits raised** (config.h, under `ORTHROS_EXTRAS`): `MODELINFOSIZE` 8,000 → 8,300 (`MODEL_LIMIT` the same; a model's
number an int16 in the saves, the streaming's ids about 10,800 under 32,767), `SIMPLEMODELSIZE` +200, `TXDSTORESIZE`
+60, `COLSTORESIZE` 31 → 39 (the game's 30 files and generic took every slot), `NUMBUILDINGS` 8,000 → 13,000,
`NUMDUMMIES` +600, `NUMENTRYINFOS` 3,200 → 5,200 (each dummy object — the map's lamp posts, barrels — takes one a sector
it overlaps, as a physical does: the game's dummies and the places' nearly filled the 3,200; the islands' 422 went past
them while the level loaded, and the null node written to corrupted the heap — the game then stopped in `malloc` or
loading the save, the pool of entry nodes found full), `NUMCOLMODELS` +250, `NUMPTRNODES` 50,000 → 62,000, `TWODFXSIZE` +100 (the game's IDE files hold
1,069 of 1,210), `NUMVISIBLEENTITIES` 4,000 → 5,000; the paths — the game's paths.ipl takes 9,642 nodes of 9,650 —
`NUM_PATHNODES` 14,000 (a link holds a node in 14 bits: 16,383 at most), `NUM_CARPATHLINKS` +1,500,
`NUM_PATHCONNECTIONS` +7,600 (their count an int16), the detached groups (cars and boats 1,024 → 1,536, pedestrians'
1,214 → 2,314), the external nodes 4,600 → 8,000, the temporary nodes 6,000. The navigation and information zones are not
raised (saved whole).

**The saves**: the paths' nodes' flags are saved by index (`CPathFind::Save`): the islands' car nodes come after the
game's car nodes and their pedestrians' after the game's — which shifts the game's pedestrians' nodes. A save now holds the
game's nodes only, in the game's own layout (the islands' never saved), so every save — older ones, the game completed at
100 % — loads as before, and a save made now loads in an engine without the islands. Nothing else saved changes.

**A collision past 55,000 bytes in a streamed file** (`CFileLoader::LoadCollisionFile(buffer)`,
`LoadCollisionFileFirstTime`: each entry copied into `work_buff`, 55,000 bytes, unchecked — the islands' grounds take up
to 64 KB): read in place, never copied past it (the places' fix was the `COLFILE` reader's).

**Weight** (the build `data/installers/vice-city-mods/build/2026-12-01-r45-islands`, against `r43-planes`): +63.5 MB,
about 30 MB compressed — the islands' models, dictionaries, collisions and radar tiles in `models/orthros/world.img`
(+61.6 MB; Extended Features' nine dictionaries past 1 MB lightened to 512 pixels), read as the game needs them. At the
start: `islands.ipl` (938 KB, 132 KB compressed: the instances — the game makes every building at the start — and the
paths), the IDE and islands.dat (a few KB), `fronten2.txd` (+149 KB), and the islands' collisions once (3.8 MB, 1.5 MB
compressed): the game reads every streamed collision file at its start to learn where each one's buildings are
(`CColStore::LoadAllCollision`: its own 6.7 MB) and lets them go — then they are read again only when the player is on
an island. The LODs are streamed (within 2,000 m), the grass drawn within 20 m (2,376 patches: none is drawn farther).
This folder needs the engine with `revc-orthros-islands.patch` (an older one has no room for its models and reads
neither its zones nor its paths' joins), and the engine with it reads an older folder as before (no `ZONES`: the game's
menu map, no island).

**Traffic** (`revc-orthros-islands-traffic.patch`, 2026-12-02). `-plus-r46` as built gave no car near the player on
Brooks Town, the Everglades and the estate (`freeislands` 20/23): each counter of `CCarCtrl::GenerateOneRandomCar`'s ends
(a test build's) showed none made there after the drive on Oleta, the budget not in cause (one random vehicle of the
3.6 wanted). The game makes a random car in two ways, a frame each: ahead, on screen, 100 to 120 m off, on a road whose
way to the player is under 150 m (`TestCoorsCloseness`); or out of sight to his side or behind, at the edge of the 40 m
range such a car is removed past — and none was ever made there: the one driving towards him is put 2 m along its road
from the crossing, past 40 m, and removed at once, the one driving away removed for that. A player who sees no road
ahead — the camera left looking down after a drive, a sparse network whose few roads at 110 m wind (on Brooks Town 6 of
8 more than 150 m away by road), a wall — got no traffic at all, in the city as well. And the place was drawn among the
whole map's 4,394 car nodes, 500 tries: where the network round the player is sparse, its few links crossing the
circle were seldom found. Now, under `ORTHROS_EXTRAS`: the car out of sight made at 36 m, within the range (the one
driving towards the player comes, as meant), and the tries among the car nodes within reach only (the same draw — each
node within reach as likely —, found every time). The number of random cars wanted is the game's (the road density round
the player times his zone's cars, by the settings'): only where they are made changes. The debug state's `traffic`
gives the random vehicles, the number wanted and how far they are (within 40 m, 120 m, beyond).

Measured by `freeislands` (vehicles moving within 120 m, read every 2 s for 30 s; the drive on Oleta first, the camera
left looking down as at `-plus-r46`'s failures), `-plus-r47` + the patch, 4 runs of 4 at 25/25 — at least two moving
within 120 m on each island with roads at each run; on average Oleta 2.5, Brooks Town 2.4, the Everglades 2.5, the
estate 4.4 (Gun Cay, no road: boats around in one run of four, pedestrians in each). Ocean Drive (by the Ocean View
hotel, before the drive): 3.3 on average (2.5 to 4.2), against 2.6 without the patch (2.5 to 2.9, five runs of
`-plus-r46` and `-plus-r47`) — the number of random cars wanted the same, the ones out of sight now made too: they
come by nearer. `freesaves` 17/17. Photos in `data/proof/vice-city-islands-traffic-2026-12-02/`.

**Checks** (2026-12-01, the engine `-plus-r45` + `revc-orthros-islands.patch`, the folder `2026-12-01-r45-islands` over
the live version; photos in `data/proof/vice-city-islands-2026-12-01/`): `freeislands` — each island reached
(`landtp`), its zone and name shown, its population's zone (Oleta TOUR1, Brooks Town AIRPORT, the Everglades DOCKS, Gun
Cay BEACH1, the estate RICH1), pedestrians and cars near and moving (Gun Cay: pedestrians, no road; then, after
`-plus-r46`, no car near on three islands: **Traffic** below), a car driven on
Oleta at 49 km/h, both safe houses' save points walked into and the game saved in each (the garage's car makes the
game's cheat warning come first, as for any cheat), the Oleta house's icon on the radar, every safe house's icon on the
pause menu's map (22), the teleport's map with the islands' houses (62 markers); `islands` (two players, the shared
world) 3/3 — A on Oleta, B there sees A, the island's pedestrians and cars shared (owned by one, a copy on the other);
the free mode's start in each run is the game completed at 100 % (the original save, made without the islands): it loads;
`freesaves` 17/17 — a save made with the islands, kept, the page reloaded, "Continue" and "Load Game". Not checked in a
browser: a save made with the islands loaded by an engine without them (by construction: the game's nodes only, in its
order), a boat along the islands' rings (their nodes made and paired by the tool's simulation), the bridges driven
end to end (their 28 joins read at load, their pairing the tool's simulation's), the story's sale signs (the places' mechanism,
unchanged, checked by `freeplaces`).

### The profile

The engine writes among the mounted game files, so the profile is every regular file under `/game` that is not a
mounted game file — created by the engine, or a game file it replaced (`src/ports/re3/profile.js`; the game files'
nodes are skipped, never read). Kept as `{ path relative to the root, data }`: IndexedDB `orthros-port:<game>:<version
folder>` (`profile` / `files`, `content` for the game files fetched, as GoldSrc's), and on the account without logs and
screenshots. Put back before `callMain`, each file in place of a game file of the same path. The mounted game files
are read-only, except that a game file the engine opens to write anew (`O_TRUNC`, fopen's `"w"`) is replaced by an
empty file of its own, which joins the profile (`StreamedFiles`' `rewritable` option, off for GoldSrc; opened to be
changed in place, a game file stays read-only).

Every ini file a language names (in any of `re3.languages`) is set up in the profile before the start, with the
player's language's settings, if it has any. The file used is the profile's own of that name, found whatever its case.
Failing that, a copy of the game's own is made, even when it already has these settings: the engine writes its
settings there. Failing that, a new file is created in the folders that are there, whatever their case.
`src/shared/ini.js` sets keys in place, adds missing ones to their section and missing sections at the end, and
keeps the rest byte for byte. The same settings set again change nothing.

A version's `re3.defaults` (`{ <file>: { <section>: { <key>: <value> } } }`, the same rules) are settings a profile gets
once, the player's own choice afterwards: a key takes its default when the file has not had it yet, and the file
records it in a section of its own, `[OrthrosDefaults]` (`<section>.<key>=<value>` each — the engine keeps it, as any
section of its file it reads and writes back whole); a default the manifest changes is set once more. Vice City reVC:
`{ "reVC.ini": { "Display": { "Subtitles": "1" } } }` — the cutscenes' subtitles, off in the engine's defaults, on for
new profiles and, once, for the profiles that already had them off (checked in headless Chromium 2026-10-20: a new
profile, one with `Subtitles = 0`, one turned off again after its default). The files a version's defaults name stay
out of the shared first-launch profile, as the languages' do.

A key of `re3.unchosen` (2026-11-30, the owner: "tout au max par défaut" — without overwriting a setting a player chose
himself) is set only when the profile's value is no choice: missing, one of the listed values (the engine's own
default, which the engine writes out with every other setting the first time it saves its file — `1.200000` for 1.2:
numbers compare as numbers —, or the old end of a range that grew), or the default the file last got from the
manifest (a default changed later replaces the one before, not a value the player moved since). Any other value is the
player's and stays; the default is recorded all the same (the file is not asked again until the manifest changes it).
A value can only be told from a choice where the player moved it: a setting put back by hand at the engine's default
takes the new one once. Keys without `unchosen` keep the rule above (set once, whatever the profile holds).

### State (2026-10-20)

Vice City's `vice-city-revc` ("Grand Theft Auto: Vice City — reVC", `1.1 · reVC`) is a card of its own on the home,
release `revc-web-d0f8957-r1` (the same engine as `6f038e2`'s, of a later commit whose additions it leaves out).
Checked in headless
Chromium (SwiftShader) with `tools/re3/check.mjs --new-game --reload` from the server: the home lists it available,
the page starts it on the game's menu (60 frames a second, the mouse free there), sound on after the first gesture, a
new game's first scene, back to the games saving here and on the account, the same profile found by another browser
context signed in to that account. With the bench page (the engine alone): the intro cutscene, free play on foot and
in a car (Flash FM playing, a crash into a shop front, bailing out), the keyboard, the mouse look (relative motion),
French menus (`?gameLang=fr`), 1280 × 720 and 1280 × 756 screens. The shared first-launch profile: two sessions
reported the same `Audio/sound.cache` (English and French), a third empty profile got it. The mouse's bindings
(2026-10-20): fire on the left button in a new profile's `reVC.ini`, and in one an earlier build had saved without it.
Every game page (2026-10-20): in full screen the keys of the browser's shortcuts are the game's (Keyboard Lock);
out of it, leaving with Ctrl or ⌘ held while a game runs asks first (`src/web/shell.js`): checked in the re3
page (Ctrl held after a click, its `beforeunload` cancelled); the browser's dialog itself and the keyboard lock are not
(headless Chromium shows neither).

Not checked: a save at a safe house and its load (no automated way there yet: the profile mechanism that carries
`userfiles/GTAVCsf*.b` is checked with the ini and the cache), a whole mission, long sessions, a real GPU (the frame
rate on the owner's Iris Xe), Firefox/Safari (JSPI: Chrome only). Four times in about forty runs on 2026-10-19 the
headless browser process stopped on an internal check (`trap int3` in `chrome-headless-shell`; five such stops the day
before in other Orthros runs), each during a load made of synchronous reads (a cold new game, a thin link). With
asynchronous reads, several times on 2026-10-20, the same place in the browser process's code each time (offset
`0x5a35a88` of build 1243): every time in the free mode's city a minute or so after it loads, with or without the
page's IndexedDB writes or audio output; Chromium itself (Playwright's `channel: 'chromium'`, its new headless mode)
never stopped there, and `tools/re3/check.mjs` uses it — a fault of the headless shell, the cause not established. No multiplayer (reVC has none).

## Third-party components

- Xash3D FWGS WebAssembly package `xash3d-fwgs` 1.2.2 (npm) and its wrapper `sealdev224/webxash3d-fwgs-cstrike`
  (MIT, copyright 2025 yohimik): `data/engines/xash3d-web-1.2.2/engine/`.
- Game modules compiled to WebAssembly (client, server, menu), recovered from the deployed `x8bitrain/webXash` build;
  their exact sources were unavailable on 2026-10-13: `halflife/`, `counterstrike/` of the same release.
- Xash3D FWGS native engine `FWGS/xash3d-fwgs` at `e0ece3d` with libbacktrace, mbedTLS and miniz (their notices are in
  the checkout): the dedicated server.
- `FWGS/hlsdk-portable` at `6c168fc`: reference sources only, not the source of the recovered modules.
- `Velaron/cs16-client` at `15278ca` (GPL 2 or later, with the Half-Life engine exception) and its submodules
  `Velaron/ReGameDLL_CS` (MIT), `Velaron/mainui_cpp` (GPL 2 or later), `FWGS/MiniUTL`: the modules of the
  `xash3d-web-1.2.2-cs16-15278ca-*` releases, built by `build-modules.sh`; their notices are in the checkout. The
  Half-Life Arsenal's weapons and events are ported from the Half-Life SDK (`FWGS/hlsdk-portable`): its licence allows
  non-commercial enhancements to Valve's products only.
- reVC (`github.com/mrxenginner/reVC` at `a26fff4`, the owner's choice — D099: a decompilation of Grand Theft Auto:
  Vice City, MIT with a "proof of usage" condition, see the release's `notices/reVC-LICENSE.md` and
  `notices/reVC-PROOF_OF_USAGE.md`) with its submodule librw (aap, MIT, `notices/librw-LICENSE`), as Orthros' public
  forks `Lomchat/reVC` and `Lomchat/librw` (branch `orthros`, the browser build): the engine of the `revc-web-*`
  releases, built by `tools/re3/build.sh`; OpenAL Soft's headers from reVC's `vendor/` (LGPL 2), Emscripten's
  ports SDL2 2.32.8 (zlib) and mpg123 (LGPL 2.1) linked in.
- Vice Extended (Cowboy69's modification of reVC, `github.com/Cowboy-69/gta-extended`, as published in
  `github.com/x87/gta-extended-2025`; its port into reVC by AltronMaxX, `github.com/AltronMaxX/reVC`; no licence file,
  "keep derivate work open source and give proper credit"), taken with the owner's permission (DECISIONS.md D142): the
  code of its crouch, climbs and sprints with a weapon, rewritten into `src/extras/orthros_move.cpp`, and seventeen of
  the animations its 2.6 release adds to `anim/ped.ifp` (at `4864324f`), copied into Orthros' own
  `gamefiles/anim/orthros_move.ifp` (`revc-orthros-vext-move.patch`; credits in the release's
  `notices/ViceExtended-movements.md`).
- A saved game of Vice City completed at 100 %, from GTA Save N Play (`gtasnp.com/Go49AJ`, a player's upload,
  downloaded unmodified on 2026-10-20 at the owner's request): the free mode's game completed at 100 %, `orthros/freemode.b` in the
  `vice-city-orthros` version folder, outside Git; its source and digest in that manifest's `installedFrom`.
- The game files are the games' own, never modified; their provenance is recorded in each manifest's `installedFrom`.

## Minecraft ports

`"runtime": "minecraft"` (D168, D169, 2026-12-10): Minecraft: Java Edition in the browser, with nothing to install and
no account of the game's publisher — single player (a signed-in player's private worlds on the game's own server, below
"Private worlds"; else the client's own, worlds kept in the browser), and the version's servers in its multiplayer list.

```json
"minecraft": {
  "engine": "minecraft-web-client-3.3.0",
  "servers": [{ "id": "fc2m2", "name": "FC2M2", "port": 25565, "description": "Survie · 26.3", "public": "fc2m2.minecraft.chalco.website" }],
  "clientVersions": ["26.3", "26.1", "1.21.4", "1.20.4", "1.16.5", "1.12.2"],
  "reserved": ["AnOperator", "AnotherOne"],
  "worlds": { "server": "minecraft-server-26.3", "clientVersion": "26.3", "control": 25580, "ports": [25581, 25588],
    "maxRunning": 4, "maxWorlds": 10, "quotaMB": 2048, "heapMB": 1280, "idleSeconds": 300, "viewDistance": 8 }
}
```

- **The client** is [minecraft-web-client](https://github.com/zardoy/minecraft-web-client) (MIT; TypeScript, Three.js,
  mineflayer, flying-squid for its single player: no game code), its release's self-host build installed by
  `tools/minecraft/install-engine.mjs` from `tools/minecraft/lock.json` (SHA-256 checked) into `data/engines/<id>/app/`,
  with brotli copies (`tools/minecraft/brotli-copies.mjs`: scripts, styles, JSON, WebAssembly, fonts and the single
  player's game data — 34 MB → 7 MB for r4); its sources at the tag in `data/engines/src/<id>.tar.gz`. It speaks the
  protocols from 1.8 to 26.3 (26.2 and 26.3 since `0065-native-26-3.patch`: "26.2 and 26.3 natively"); its single player
  runs 1.21.4. Since release r3 Orthros builds it from its sources with its patches (below); r1-r2 were the upstream
  archive with `tools/minecraft/patches.json` (regular expressions on the built code) applied at the install. Release r4
  (`minecraft-web-client-3.3.0-orthros-r4`, 2026-12-10) brought it close to the game's own client, as the owner asked,
  and releases r5 (`minecraft-web-client-3.3.0-orthros-r5`, 2026-12-11) and r6 (`minecraft-web-client-3.3.0-orthros-r6`,
  the third wave) go on: what it plays, draws, sounds and says is
  the game's, read in the game's classes and data (D099) and described below, each change a source patch of
  `tools/minecraft/src-patches/`, applied in this order — r4's: `0001-supported-versions.patch` (the versions offered),
  `0002-item-lore-under-name.patch` (items), `0003-entity-interact-26-1.patch` (a right click on an entity),
  `0004-sound-core.patch` (the game's sounds), `0005-item-components.patch` (items), `0006-entity-action-ids.patch`
  (sneak, sprint and dismount), `0007-vanilla-defaults.patch` (default options), `0008-squid-blocking-fixes.patch`
  (single player), `0009-french-game-data.patch` (languages), `0010-bed-sleep.patch` (beds),
  `0011-targeting-reach.patch` (targeting and reach), `0012-sp-vanilla-server.patch` (private worlds),
  `0013-sky-fog.patch` (sky and fog), `0014-lightmap.patch` (light), `0015-strip-non-vanilla-ui.patch` (the interface),
  `0016-text-components.patch` (text components), `0017-movement-physics.patch` (the player's movement),
  `0018-combat-feel.patch` (combat), `0019-controls-options.patch` (controls), `0020-entity-models.patch` (entity
  models), `0021-maps.patch` (maps), `0022-mesher-liquids-tints.patch` (liquids and block tints),
  `0023-player-skins.patch` (players' skins), `0024-game-keys.patch` (the game's keys); r5's:
  `0025-villager-trading.patch` (trading), `0026-use-item-hand-loop.patch` (the right click), `0027-pick-block.patch`
  (Pick Block), `0028-gameplay-sounds.patch` (the player's own sounds), `0029-mining-progress.patch` (breaking a block),
  `0030-connection-screens.patch` (joining and leaving), `0031-french-interface.patch` (the interface's language),
  `0032-death-and-game-events.patch` (death and game events), `0033-item-tooltips-names.patch` (item tooltips and
  names), `0034-window-types.patch` (screens the inventory library lacked), `0035-vehicles-26-1.patch` (vehicles and
  mounts), `0036-hud-bars.patch` (the player's bars), `0037-particles.patch` (particles), `0038-icon-glint-tints.patch`
  (items' looks), `0039-hotbar-slot-overlays.patch` (the hotbar and the slots' overlays), `0040-mob-variants.patch` (mob
  variants and babies), `0041-level-events-explosions.patch` (level events, jukeboxes and explosions),
  `0042-ambient-soundscape.patch` (the ambient soundscape), `0043-music-mixer.patch` (music and the sound mixer),
  `0044-weather.patch` (weather), `0045-camera-overlays.patch` (camera overlays and effect fog),
  `0046-effects-hud.patch` (status effects), `0047-stations-enchant-anvil-brewing.patch` (stations),
  `0048-inventory-fidelity.patch` (inventory screens), `0049-advancements-stats.patch` (advancements, statistics and
  toasts), `0050-signs-banners.patch` (signs and banners), `0051-entity-render-details.patch` (entity details),
  `0052-animations-poses.patch` (animations and poses), `0053-keybinds-screen.patch` (the Key Binds screen),
  `0054-chat-display-titles.patch` (the chat, titles and action bar), `0055-chat-completion.patch` (the chat's command
  line), `0056-tab-list-scoreboard.patch` (the tab list and the scoreboards), `0057-f3-debug.patch` (the debug screen),
  `0058-spectator.patch` (spectator mode), `0059-social-interactions.patch` (Social Interactions),
  `0060-world-border-collisions.patch` (the world border and what the player bumps into), `0061-open-to-lan.patch` (Open
  to LAN), `0062-closed-captions.patch` (closed captions), `0063-squid-survival-basics.patch` (single player survival),
  `0064-server-integration.patch` (what a server says about itself), `0065-native-26-3.patch` (26.2 and 26.3
  natively; it also brings what the patches before it send and read to 26.3's protocol); r6's:
  `0066-use-movement-elytra-riptide.patch` (an item in use, the elytra and Riptide), `0067-creative-inventory.patch`
  (the creative inventory), `0068-contextual-bar.patch` (the bar above the hotbar and the locator bar),
  `0069-stations-recipe-lists.patch` (stonecutter, loom, smithing and cartography tables), `0070-recipe-book.patch`
  (the recipe book), `0071-block-entity-animations.patch` (block entities that move, and the other players' cracks),
  `0072-held-items-armour.patch` (held items and worn armour), `0073-sp-world-screens.patch` (the world screens),
  `0074-options-screens.patch` (the Options screens), `0075-title-menus.patch` (the title screen and the menus'
  backgrounds), `0076-operator-tools.patch` (operator tools), `0077-multiplayer-screen.patch` (the multiplayer screen),
  `0078-resource-packs.patch` (resource packs) and, last, `0079-slow-link-startup.patch` (a first join on a slow link;
  it also fits what the r6 patches before it load into its game data in parts and its order of downloads).
- **Built from its sources** (2026-12-10): `sh tools/minecraft/build.sh <release id>` — the pinned sources
  (`data/engines/src/minecraft-web-client-<tag>.tar.gz`) with Orthros' patches (`tools/minecraft/src-patches/*.patch`,
  applied in name order, each cleanly) built the way its authors build their self-host release (Node 22, `pnpm install`,
  `pnpm build`) in a Docker container capped in memory under the project's one-compile-at-a-time lock (~1.5 min, a warm
  store), then installed by `install-engine.mjs --dist` (release.json lists the source patches and their digests; the
  client's and the renderer's source archives, given by build.sh, are put in `data/engines/src/` before the release, so
  a release in place always has them). The build tree and its node_modules stay in `/tmp/orthros-scratch/mcbuild/` (or
  `--work <dir>`, erased at each build: only a folder under `/tmp/orthros-scratch/`, not a dev.sh one, absent, empty or
  an earlier build tree), with the pnpm store and the tools' caches (pnpm, the game's jar its worldgen data is read
  from, Mojang's files below, each kept by its digest). What a source build takes besides its sources is pinned in
  `lock.json` and made in one sequence, the same in `build.sh` and `dev.sh build` (`tools/minecraft/lib.sh`): on the
  host, the sound map's inputs (`mc_sounds_map`: the self-host release's `sounds.js` — `lock.json` `soundsMap`, its
  SHA-256; upstream's CI downloads it from a branch that moves — from an installed release, and the sound pack's
  metadata), the renderer's pinned build files when it is patched (`mc_renderer_scripts`, below), the game's entity
  models (`mc_entity_models`: read from its client jar, Java 25 on the build's machine; "Entity models" below) and the
  client's minecraft-data with 26.2 and 26.3 (`mc_minecraft_data`, in the tree's `vendor/`: "26.2 and 26.3 natively");
  then in the container (`container.sh`) `deps` (the dependency patches declared), `install`, `sounds` (the sound map,
  `dist/sounds.js`, built by `tools/minecraft/sounds.mjs map` from the upstream map — its versions 1.9.4 to 1.21.4 kept,
  their ids from ViaVersion's mappings — and the sound pack's version; without it the client plays no sound), `build`
  and `workers` (the renderer's worker bundles); then the output checked (`mc_check_dist`: the page, the sound map of
  the sound pack, the worker bundles; `install-engine.mjs` refuses a client without its sound map too). The install adds
  the game's sound pack when it is not installed yet ("The game's sounds"), the game's texts in other languages
  (`app/lang/`, "Languages") and the game's files the client reads from its release (`app/vanilla-assets/`: the bitmap
  fonts of text components and the win screen's texts, the title screen's splash texts and edition logo and the game's
  pack icon, from the game's client jar the build cached, else the lock's: "Text components", "Death and game events",
  "The title screen and the menus' backgrounds", "Resource packs"; and the title screen's panorama as WebP,
  `tools/minecraft/panorama.mjs`), then a brotli copy beside every file that compresses (`brotli-copies.mjs`: "A first
  join on a slow link"), and keeps the client's minecraft-data in `data/engines/src/`. Tables
  generated once and kept in their patch instead, made again by hand for another game version: the renderer's biome
  colours (`tools/minecraft/biome-colors.mjs`, "Liquids and block tints"), the blocks' sound types
  (`tools/minecraft/block-sounds.mjs`, "The player's own sounds"), the items' default components and their kin
  (`tools/minecraft/item-tooltip-data.mjs`, "Item tooltips and names") and the creative inventory's tabs
  (`tools/minecraft/creative-tabs.mjs`, "The creative inventory"). The worldgen datapack upstream's build fetches
  by default (Terralith) is left out (`GENDATA_EXT_URL=off` in the container: "Single player"). A change is developed
  with `sh tools/minecraft/dev.sh new|build|serve|stop|patch|dep-patch|rm <name>`: a tree of its own (a clone of the
  patched build tree, node_modules hard-linked, pnpm's metadata files its own, the build's generated data copied — made
  again by `build` when the tree's `scripts/makeOptimizedMcData.mjs` is not the one that made it (its digest beside it,
  `generated/.orthros-mcdata-script`: version data of an older script gave a 26.1 player a height of 0.18); a release
  build starts from a fresh tree), built the same way (~30 s), served by a scratch Orthros server of this checkout with
  a scratch games folder (the Minecraft version, the live servers) and the build as the release
  `minecraft-web-client-dev` (with the game's languages, its vanilla assets — from the builds' cached client jar, else
  the live release's — and title-screen panorama, the installed sound pack and the install's brotli copies;
  `ORTHROS_MC_CLIENT_VERSIONS`, `ORTHROS_MC_SERVER_PORT` and `ORTHROS_MC_SERVER_PACKS` choose the versions offered, a
  scratch server in place of the first one and its resource packs); `patch` prints the tree's changes as the next
  `src-patches/` file. The client's own unit tests (vitest: `entityInteract.test.ts`, `itemComponents.test.ts`,
  `targeting.test.ts`, `movementPhysics.test.ts`, `attackStrength.test.ts`, `combat.test.ts`, `vanillaInput.test.ts`,
  `chatUtils.test.ts`, `soundsMap.test.ts`, and r5's and r6's beside the modules they test — `merchantOffers.test.ts`,
  `useItemHands.test.ts`, `pickBlock.test.ts`, `blockBreaking.test.ts`, `hudBarsLayout.test.ts`,
  `movementWhileUsing.test.ts`, `creativeItems.test.ts`, `locatorBar.test.ts`, `stationLists.test.ts`,
  `recipeBookLogic.test.ts`, `heldItemsArmour.test.ts`, `javaSeed.test.ts`, `opToolsProtocol.test.ts`…; the
  renderer's in its patch) run in a dev tree, `node_modules/.bin/vitest run <file>` from its root, not in `make test`;
  the client's `tsc --noEmit -p .` checks them too.
- **Dependencies** (mineflayer, minecraft-renderer, minecraft-inventory, prismarine-*, `@zardoy/flying-squid`…) are
  changed with pnpm's own patches, never by editing node_modules (every file there is a hard link into the pnpm store
  all trees and builds share): `dev.sh dep-patch <name> <package>[@<version>]` gives an editable copy — the published
  package (pnpm patch `--ignore-existing`) with the tree's patch of it applied by `dep-patches.mjs open`, since pnpm's
  own lookup misses it for a package installed from git (mineflayer, minecraft-protocol, prismarine-*: its patch-commit
  then wrote only the new change, and upstream's minecraft-protocol fixes were lost) —, `… commit` writes the whole
  difference (old patch and new change) in the package's patch file — the one it had, whatever name pnpm gives it, else
  `patches/<name>[@<version>].patch` — and installs it, and `dev.sh patch` carries that file — not package.json nor
  pnpm-lock.yaml: the build derives their patch entries and the lockfile's patch hashes from the files of `patches/`
  (`tools/minecraft/dep-patches.mjs sync`, run in the container: pnpm writes the lockfile again, and nothing but patch
  hashes may move in it — compared value by value with the lockfile found, or with a dev tree's baseline lockfile in
  `dev.sh build` and `dep-patch … commit` (whose own relock by pnpm is undone and made by `sync` instead), else the
  build stops; the install stays `--frozen-lockfile`), so two src-patches that each patch a different dependency never
  conflict. Two files that could patch one package (`minecraft-renderer.patch` beside
  `minecraft-renderer@0.1.157.patch`) stop the build: pnpm would apply one only. Source patches that change the same
  dependency each add their change to its one file, in their order: `patches/minecraft-renderer.patch` carries the
  renderer changes of nine of r4's (`0007-vanilla-defaults.patch`, `0013-sky-fog.patch`, `0014-lightmap.patch`,
  `0018-combat-feel.patch`, `0020-entity-models.patch`, `0021-maps.patch`, `0022-mesher-liquids-tints.patch`,
  `0023-player-skins.patch`, `0024-game-keys.patch`), of most of r5's (its sounds, particles, weather, camera, items'
  looks, entities, signs, the debug screen, 26.3's models) and of r6's `0071-block-entity-animations.patch`,
  `0072-held-items-armour.patch` and `0075-title-menus.patch`, `patches/minecraft-inventory.patch` those of
  `0005-item-components.patch`, `0008-squid-blocking-fixes.patch`, `0015-strip-non-vanilla-ui.patch` and
  `0016-text-components.patch`, of r5's screens (trading, tooltips, the hotbar's overlays, stations, inventory
  screens, the interface's language) and of r6's `0067-creative-inventory.patch` and
  `0069-stations-recipe-lists.patch`; mineflayer (r6: `0066`, `0078`), mineflayer-mouse, minecraft-protocol,
  prismarine-block, prismarine-registry, prismarine-windows (r6: `0069`), `@nxg-org/mineflayer-physics-util` (r6:
  `0066`), mc-assets (r6: `0071`, `0072`, `0079`) and Space Squid (r6: `0066`, `0073`, `0079`) likewise,
  prismarine-chunk since `0065-native-26-3.patch`. `dev.sh dep-patch … commit` puts the client's minecraft-data in the
  tree's `vendor/` first (`lib.sh mc_minecraft_data`: the install reads it there, and a tree never built had none).
  Checked 2026-12-10: a one-line change of minecraft-protocol keeps upstream's four file diffs
  (the file's diffs come in git's order, so its first change moves the whole file); mineflayer (from git, key
  `mineflayer@8.0.0`) patched twice keeps both changes; a renderer patch made by name then reopened as
  `minecraft-renderer@0.1.157` stays one file `minecraft-renderer.patch`; a lockfile resolving another prismarine-nbt
  than the baseline stops the build. The client bundles minecraft-renderer's `src/` itself, but copies its worker
  bundles (`mesher.js`, `mesherWasm.js`, `lightOwnerWorker.js`, `threeWorker.js`) prebuilt from the package: with a
  renderer patch (or `ORTHROS_MC_RENDERER_WORKERS=rebuild`) they are built again from the patched sources by the
  renderer's own build scripts of its pinned release, with its `tsconfig.json` at the build's root as in its repository
  (`lock.json` `renderer` `workerBuildFiles`, the archive in `data/engines/src/`, each file checked by its SHA-256;
  `tools/minecraft/renderer-workers.mjs`, which also puts the generated entity models in their place; the npm package
  has no tsconfig.json, and without it the bundles lost the strict mode and ES2022 class-field semantics of the prebuilt
  ones), so that the patch reaches the world's meshing; its Rust mesher (WebAssembly) is not rebuilt. They are built
  with the client's installed dependencies, the versions its main-thread code runs with, where the renderer's own
  lockfile has others — which makes them smaller, measured 2026-12-10 without a patch: `lightOwnerWorker.js` the same
  size (53,392 bytes); `mesher.js` 872 KB against 877 KB (source maps compared: prismarine-block once where the prebuilt
  bundle has about two copies, prismarine-chat 1.13 against 1.12, prismarine-nbt 2.8 against 2.7, prismarine-registry
  1.12, prismarine-biome 1.4, protodef 1.18 against 1.19, lodash.get added); `threeWorker.js` 3.7 MB against 4.2 MB: the
  prebuilt bundle holds three.js twice — r184 and r156, which the renderer's lockfile gives skinview3d@3.4.1 (it
  overrides only `@types/three`) — where the client's override (`three: 0.184.0`) leaves one (esbuild metafile of the
  rebuild, string literals of both bundles). Browser check of such a build on FC2M2 (26.1): the default renderer
  (mesher.js, mesherWasm.js, lightOwnerWorker.js) loaded 25/25 chunks, 71 of 154 entities in view, no page or worker
  error; the multi-thread one (Options: three.js Multi-thread EXPERIMENTAL, threeWorker.js) loaded 25/25 chunks and
  rendered the world, and its "World renderer not initialized" errors (chunk packets fed before the worker's world
  starts, `feedChunkPacket`) are upstream's: alternating the rebuilt and the prebuilt threeWorker.js in one browser, R
  0 / P 20 / P 22 / R 20 — none on a browser's first join, with either. Since `0004-sound-core.patch` that renderer is
  no longer offered (it plays no sound from a place in the world): a player who chose it gets the default one.
- **The versions offered** (Options > Client Settings... > Default Version, worlds, servers' list) end at the newest the
  client has both data and protocol for (`src-patches/0001-supported-versions.patch`): 26.1 with 26.1.1 and 26.1.2 until
  r4 — minecraft-data listed the protocols of 26.2 and 26.3 without their data, and choosing them failed with a
  TypeError; a version without data now stops with "Version … is not supported" —, 26.3 since `0065-native-26-3.patch`
  gave the client their data. The list is in ascending order, as its callers expect (the newest last: `latest` and a
  world's version are compared with it — the protocol table lists 26.1.2, 26.1.1, 26.1, so a 26.1.2 world was taken for
  a newer one and loaded as 26.1); Default Version shows "Latest (26.1.2)", 26.1.2, 26.1.1, 26.1, 1.21.11…, and Create
  World offers each minor's newest patch (1.16.5, 1.20.6 where it offered 1.16.4, 1.20.5). A world joined as 26.1.2
  stays undrawn ("Do not have data for 26.1.2": the renderer's workers have no data under that name, seen on a private
  world, which therefore joins as 26.1).
- **26.2 and 26.3 natively** (`src-patches/0065-native-26-3.patch`, 2026-12-11): the client speaks FC2M2's own version,
  so ViaVersion and ViaBackwards are out of its path — sulfur, cinnabar, poplar, the sulfur caves and the dappled
  forest, the sulfur cube and the cushion are the game's, no longer stand-ins (their items in creative — the creative
  inventory's 26.3 tabs, checked on a scratch vanilla 26.3 server: "The creative inventory" — and their sounds — the
  sound pack `minecraft-sounds-26.3`, not yet checked in a browser: the pack comes with the release's install);
  `/viaversion list` shows the player under `[26.3]`.
  - **Data**: minecraft-data has 26.2 and 26.3 only in open pull requests. `tools/minecraft/minecraft-data.mjs build`
    makes the package the client installs: the published 3.117.0 (npm, its sha512) with each version's files from the
    pull requests' commit (#1300, #1301, #1345, #1348: `lock.json` `minecraftData`, each file by its SHA-256), their
    `dataPaths` entries and the features 26.3 needs (`playerActionHasChangeDestroyDirection`, `swingUsesPunchPacket`,
    `teleportConfirmHasPosition`, and Orthros' `animateWithoutSwings`: #1354), the player list's action order and
    `listed` field fixed (#1350, #1353), 26.3's `spectator_action` entity an `optvarint` as 26.2's (the game's
    `OPTIONAL_VAR_INT`: 0 for none, else the id + 1; the data had an option, a boolean then a varint, and the server
    disconnects on the byte left over), packed the same bytes every time (`3.117.0-orthros.2`, its SHA-256 in the lock).
    `minecraft-data.mjs check <version> --reports <dir> --base-reports <dir>` compares it with the vanilla server's
    reports (`minecraft-data.mjs reports <server jar> <dir>`: its data generator): every block and state, item, entity,
    sound, particle and attribute id, every packet id, the item component types — 26.2 and 26.3 identical (2026-12-11).
    The client's `package.json` overrides minecraft-data with `file:vendor/<it>` (the lockfile's integrity its sha512):
    `lib.sh mc_minecraft_data` puts it in the build tree's `vendor/` from `data/engines/src/` (where
    `install-engine.mjs` keeps it), else the builds' cache, else builds it. Its 26.2 and 26.3 add 0.3 MB to the client's
    version data (`mc-data.*.js`, 3.2 → 3.5 MB).
  - **Protocol** (the libraries' dependency patches, each read in the 26.3 server's classes): minecraft-protocol
    speaks 26.2 and 26.3 (`entityDelta`: an entity's move as one delta or as steps, `VecDelta`; an unsigned `lpVec3`
    scale); prismarine-chunk reads and writes the light masks as byte arrays from 26.3 (`ByteBufCodecs.BIT_SET`, both
    `map_chunk` and `update_light`; the renderer's own WebAssembly parser of `map_chunk` reads them right as it is:
    blocks and light identical to prismarine-chunk's on 12 chunks of a 26.3 server); mineflayer: the player action ids
    shifted by 26.3's `CHANGE_DESTROY_DIRECTION` (digging, drop, release, swap hands: also the client's own,
    `src/mineflayer/playerActionIds.ts`), the attack button's swing as `punch` (no swing packet any more: the server
    animates it for the others, `swing_animation`, and sends the puncher none), `teleport_confirm` with the
    position and rotation (no position packet after it, as `handleMovePlayer`; only the newest teleport answered),
    entity moves by steps, `sync_entity_position` stepped, the animation ids without the swings, the particles'
    speeds; the bed's 26.2 bounce for a 26.2+ client.
  - **The other r5 packages on 26.3** (the integration's adaptation, in this patch; each version gate keeps 26.1 and
    older as they were): the attack's swing each tick of a dig is the punch (`continueAttack`), a spectator's click on
    an entity `spectator_action` (from 26.2, with the entity's id + 1), the critical hits' particles at 26.3's animation
    ids (1 and 2), the server's particles with their speed per axis and their spread (`randomizationType`), the
    on-ground flag of stepped entity moves (a bee's wings), the advancements' positions (`x`, `y`), an explosion's sound
    only when its packet asks for it (`playSound`), and the Statistics screen's ids (26.2's are 26.1's; 26.3 adds
    `sleep_in_straw_bed`). Not adapted: the other tables generated from 26.1.2 (block sounds, pick items, compostables,
    item tooltips, the command arguments' parsers) lack 26.3's new blocks, items and parsers, which take their defaults
    (upstream's sound guess then stone's, the item's own name, no prediction, a word).
  - **Entity models** (`entity-models.mjs`: their layers from the 26.3 client jar; the renderer's patch): the sulfur
    cube as `SulfurCubeRenderer` draws it — its inner cube under the translucent outer one, the small model for a baby,
    its size, and the block it holds (its body slot) in place of the inner cube —, and the cushion in its colour
    (`CushionRenderer`). Not drawn: its squish and its fuse's swell, a head it wears.
  - **The page** keeps a player's choice of an older version only (`clientVersion` in the browser, empty for the
    newest): a newer first version in the manifest reaches everyone else at once.
  - **Not done**: the movement attributes 26.2 added (`air_drag_modifier`, `friction_modifier`, `bounciness`: their
    defaults change nothing; a server that sets them is not predicted), `name_tag_distance`, the falling blocks'
    transient block (`add_transient_block`: the block arrives with its own update), the server's post effects; single
    player stays 1.21.4 (Space Squid) and private worlds 26.1.2.
  - **Install**: `tools/backup.sh snapshot -m "minecraft 26.3"`; a release built with this patch
    (`build.sh`: it installs the minecraft-data archive in `data/engines/src/` and the sound pack
    `minecraft-sounds-26.3` — the files the 26.1 pack has linked from it); the version's manifest: its engine, and
    `"clientVersions": ["26.3", "26.1", "1.21.4", "1.20.4", "1.16.5", "1.12.2"]`, then the Orthros server restarted.
  - **Checked** 2026-12-11: two mineflayer bots of the patched libraries on a scratch Paper 26.3 (ViaVersion beside it)
    — teleports, teams, particles, the new blocks and the sulfur cube, digging, placing, attacks and swings seen by the
    other, respawn, walking with the server agreeing to the position —, no decoding error; in the browser (SwiftShader),
    a guest on that server: native 26.3, the new blocks drawn with their textures, sulfur cubes (one holding a gold
    block) and a cushion with the game's models, no page error, no outside request; then two guests on FC2M2 at 26.3,
    each seeing the other.
- **Default options** as the game's (`src-patches/0007-vanilla-defaults.patch`, 2026-12-10; a player's own settings are
  kept — the client stores only values that differ from its defaults, so everyone else gets the new ones at once): the
  renderer's Vanilla visual preset (no swaying plants, colour grading — which would tint over the lightmap — or sun
  shadows, vanilla face shading, and vanilla's vignette — dark edges in dark places — but on weak mobile GPUs, which
  skip its full-screen pass; the renderer's own cheap-effects preset, the one a fresh install used to get, is shown as
  Extra instead of Default), FOV 70 (the renderer's default), the black block outline as vanilla draws it (0x66000000:
  40 % opacity, `Window.getAppropriateLineWidth` 2.5 px, more above 1920 px), Master Volume and Music 100 %, the same
  frame rate when the client's frame loses the keyboard focus (`backgroundRendering: 'full'`: a click on Orthros' header
  no longer throttled the world to 20 fps; the player's Max Framerate still applies — the renderer's `applyFpsLimit`
  dropped every cap with 'full' — and a hidden tab still stops). Render distance 10 on computers (3 on other touch
  devices, 2 on weak mobile GPUs, as before), with the renderer's adaptive pacing on (it lowers the distance a step
  while play stutters, then raises it back); the slider goes from 2 to 32 (16 in the in-browser single player, which
  generates what it sends: it is never asked for more). The distance drawn is vanilla's `getEffectiveRenderDistance`:
  the player's, at most the server's view distance (the login packet's, then `update_view_distance`'s; also when the
  renderer is switched), and the area is vanilla's rounded one (`ChunkTrackingView.isInViewDistance`, renderer
  `spiral.ts`: 385 columns at 10, not the square's 441) — servers send that area and a ring more, so the chunk loading
  indicator clears; it stayed on for ever at 10 or more (the square's corners never came) and above the server's 10.
  Measured on FC2M2 (a protocol client, 2026-12-10): Paper answers a client distance d with `update_view_distance`
  min(d+1, 10) and sends vanilla's server area for that radius (473 columns, 2.0 MiB, for 10; 401, 1.75 MiB, for 8; 117,
  0.5 MiB, for 3), nearest first at 75 columns/s — its own pace (`player-max-chunk-send-rate` 75): it sends no
  `chunk_batch_start`/`chunk_batch_finished`, so the client's answer to a batch (mineflayer's copy of vanilla's
  ChunkBatchSizeCalculator, `chunksPerTick` = 7 / its weighted ms per chunk, which slows a server down on a slow link)
  is never asked for, and a probe with that calculator measured the same as one answering a fixed 50 per tick. Over an
  85 KB/s link (100 ms) the near columns arrive at the same time whatever the distance (radius 2 by 3.5 s, 4 by 8.3 s),
  all of them by 30.2 s at 10 (25.7 s at 8, 9.1 s at 3), and the other packets wait behind the chunks meanwhile (a
  ping's round trip up to 21.4 s at 10, 18 s at 8, 5.2 s at 3; normal after 38, 33, 11 s), keep-alive answers too:
  within Paper's 30 s limit (no kick), above the 15 s of a vanilla server, which does send batches and so slows down for
  that client (not measured here). The loading screen (single player) waits for the columns within 2 chunks of the
  player, no longer all of them, as vanilla's shows the world once the player's surroundings are drawn: at 10, single
  player had to generate and draw 385 columns first. Server state packets the client ignored
  (`src/mineflayer/plugins/serverState.ts`): `face_player` (`/tp … facing`) turns the player, `chunk_biomes`
  (`/fillbiome`) replaces the columns' biomes and draws them again, `set_ticking_state`/`step_tick` set the player's
  tick to the server's rate when it is under 20 per second (vanilla's `getTickTargetMillis`; non-player entities'
  animations are not frozen by `/tick freeze`). Browser checks on FC2M2 (SwiftShader, which the client counts as a weak
  GPU: 2 chunks, no vignette): at 6, 157 of 157 columns drawn and the indicator cleared in 30 s (265 received); at 12,
  drawn 10, total 385 (received 473); `/tp … facing` turned the player within 0.7 s (yaw and pitch within 0.001 rad);
  the player's tick 50 ms. Single player at 10: the world shown after 33 s with 45 of 385 columns drawn (the rest
  loading in view); the previous wait for all of them had not ended after 200 s (49 columns at 3: 40 s). With the
  client's frame unfocused, a Max Framerate of 30 stays 30 with 'full' (20 with '20fps', none without a Max Framerate).
- **Targeting and reach** as the game does them (`src-patches/0011-targeting-reach.patch`, 2026-12-10; read in the
  classes of the 26.3 server, Mojang's jar, unobfuscated): what the crosshair targets is `GameRenderer.pick`, in the
  client's `patches/mineflayer-mouse.patch` (`dist/reach.js`) — one ray from the eye (the pose's eye height: standing
  1.62, crouching 1.27, swimming, crawling or gliding 0.4, sleeping 0.2, times the scale attribute; the pose is the
  physics engine's), the block under it within `block_interaction_range` (4.5, 5 in creative), the nearest pickable
  entity before that block within `entity_interaction_range` (3, 5 in creative) — an entity hit past that range is a
  miss, neither it nor the block behind it. The ranges are the attributes the server syncs, with their modifiers; none
  synced, the default, with the creative modifier a vanilla server would send (1.20.4 and older: 4.5 or 5, 3 or 6). It
  replaced an entity reach measured from the feet (about 2.5 blocks at eye level, an adjacent mob missed when looking
  down) and a block reach of 5. Pickable as `Entity.isPickable`: every living entity — one missing from the plugin's
  list by its minecraft-data kind: the 26.x mobs (parched, copper golem, happy ghast, nautilus, zombie nautilus, camel
  husk, mannequin) could not be targeted, nor hit, ridden or leashed —, vehicles, item frames, paintings, end crystals,
  falling blocks, primed TNT, interaction entities, shulker bullets and the redirectable projectiles (fireball, wind
  charges: pick radius 1); not a spectator, an item, an arrow or another projectile, a display. (The plugin's
  `isEntityAttackable` list also tells minecraft-renderer which entities without a model of their own to draw as a box:
  interaction entities and breeze wind charges stay off it, `reach.js` picks them anyway; the 26.x mobs have the game's
  models, "Entity models".) Boxes are the game's (`src/mineflayer/entityDimensions.ts`): each baby's own size, slimes'
  and magma cubes' size, phantoms' size, pufferfish puffed or not, salmon variants, players' and mannequins' poses,
  sitting camels, a goat's long jump, digging sniffers and wardens, a shulker's opening on a floor (its physical peek;
  on a ceiling or a wall it grows down or sideways, and keeps the cube's size here), small armor stands, an interaction
  entity's width and height, times the scale attribute. mineflayer's own block ray and `canDigBlock` (the server's test:
  the block's cube within the range + 1) use the same eye; the camera's eye height eases toward it, halfway each tick
  (`Camera.tick`). By game mode: in spectator no digging, no placement prediction, no item use (the click on a block
  still reaches the server); in creative no breaking with a sword, the trident, the mace or the debug stick
  (`Item.canDestroyBlock`; a stack's own `tool` component decides); in adventure breaking what the held item's
  `can_break` allows and a placement predicted on what its `can_place_on` allows (the plugin's `adventurePlaceAllowed`
  setting; `src/mineflayer/blockPredicate.ts`: block ids, block tags from the server's `tags` packet, state properties;
  a predicate on block entity data matches nothing here), the block's outline shown in adventure only where one of them
  allows (`shouldRenderBlockOutline`). The middle click picks what is targeted ("Pick Block", below). The held item's
  own `attack_range` (a spear's) picks first: "Spears and the 26.x weapon components". Not done: the ender dragon's
  parts (its whole box is targeted). (The tooltip's can break / can place lines: "Item tooltips and names".)
- **Pick Block** (the middle button; with Ctrl, ⌘ on macOS, the block's data) as the game does it
  (`src-patches/0027-pick-block.patch`, 2026-12-11, `src/mineflayer/pickBlock.ts`; read in the 26.1.2 server's classes).
  It replaced a pick that wrote the targeted block into the held slot with `set_creative_slot` in every game mode: a
  ghost item in survival (the server never had it), the held stack lost in creative, no entity, no Ctrl, fluids given as
  buckets. From 1.21.4 on the client only names the target, `pick_item_from_block` (position, Ctrl) or
  `pick_item_from_entity`, and changes nothing itself; the server's `tryPickItem` chooses, and its `held_item_slot` and
  slot packets reach the hotbar through mineflayer: the first stack of the same item and components selected in the
  hotbar or swapped into it from the rest of the inventory (`Inventory.pickSlot`: the first empty hotbar slot from the
  selected one, else one not enchanted); nothing in survival or adventure without it; in creative the item added there,
  the slot's stack moved to a free slot (`addAndPickItem`), a mob giving its spawn egg, a vehicle or a decoration its
  item, Ctrl a block entity's contents. FC2M2 (through ViaVersion) and the private worlds (the game's own server) do it.
  Space Squid answers the same packets and the older `pick_item` from the client's side (`installLocalServerPick`,
  hooked in `flyingSquidEvents.ts`), with the clone items of the 26.1.2 server (crops their seeds, wall variants their
  standing item, potted plants the plant, candle cakes a cake, a tripwire string, none for air, fluids, fire or portals)
  and without a block's data. Before 1.21.4 the client does what the game's client of those versions did: an entity only
  in creative, creative slots written by the client, in survival the hotbar slot selected or `pick_item` asking the
  server to swap (1.13 to 1.21.3). In spectator the middle button picks nothing.
- **A right click on an entity** sends what the game sends (`src-patches/0003-entity-interact-26-1.patch`,
  `src/mineflayer/entityInteract.ts` replacing mineflayer-mouse's `activateEntity`): the point where the eye's ray
  enters the entity's box, relative to its feet (the eye itself from inside the box, the box's middle when the ray no
  longer meets it: the entity moved since it was picked) — an armour stand gives the piece of equipment at that height
  —; on 26.1 in one `use_entity` carrying it, before 26.1 in `interact_at`, then `interact` unless the client sees the
  first one consumed (an armour stand, with anything but a name tag in the hand, outside spectator). mineflayer-mouse
  sent a fixed point (0.58, 0.58, 0.58) whatever was clicked, and on 26.1 a packet of the old shape that cannot be
  encoded: nothing happened, and the client then wrote nothing more until the server timed the player out —
  readable-stream destroys a transform whose `_transform` fails, so the first packet the serializer could not encode
  silenced it for good. The client's patch of minecraft-protocol (`patches/minecraft-protocol@1.68.0.patch`,
  `src/client.js`) now drops, in the play state, a packet it cannot write or read and goes on (a `warning`, not an
  `error`), caught in the transform itself: no stream rebuilt or piped again, nothing queued around it lost, compression
  untouched — for every packet, single player's included. Its path for an unreadable incoming packet had the same
  silence: it rebuilt the deserializer through `setSerializer`, which also replaced the serializer with one piped
  nowhere. Its unit test (`entityInteract.test.ts`) uses the real serializers of 26.1 and 1.21.4; it fails with the
  former minecraft-protocol patch, and on a ray parallel to a face of a box it misses, which gave a non-finite point.
  Checked 2026-12-10 on FC2M2 (26.1, Paper 26.3 with ViaVersion): a guest's two right clicks on a sheep (out of reach,
  through `activateEntity`) wrote `use_entity` with its location — (0.45, 0.14, −0.01) at the feet, (0.45, 0.89, −0.18)
  higher —, no warning, no error, and the guest stayed connected, keep-alives answered, until the browser closed 1.5 min
  later. Not checked in a browser: the effects in reach (an armour stand's slots, a villager's trades, a boat), no such
  entity being in reach of the spawn, and the live world's armour stands not touched. Both hands are tried as the game
  does it: "The right click", below.
- **The right click** is the game's (`Minecraft.startUseItem`, `MultiPlayerGameMode`;
  `src-patches/0026-use-item-hand-loop.patch`, `src/mineflayer/useItemHands.ts` replacing mineflayer-mouse's
  `updatePlaceInteract` and `activateEntity`, wrapping its `update`, `startUsingItem` and `stopUsingItem`): every 4
  ticks while the button is held and no item is in use — on an entity too, where the plugin used only the press —, never
  while a block is being broken, the main hand then the off hand: the entity targeted (`use_entity`), else the block
  targeted (`use_item_on`, always sent: the block's own use — `useItemOn` with the hand's item, then for the main hand
  `useWithoutItem`, both skipped when sneaking with something in a hand —, then the item's on that block, `useOn`), else
  the item itself (`use_item`, also for an item that does nothing or is on cooldown), until one takes the click. The
  client cannot run the game's rules: what each takes is predicted from tables read in the 26.1.2 server's classes
  (unobfuscated: `javap`): blocks that open, toggle or take an item (containers and workstations, doors and trapdoors
  but iron ones, gates, buttons, levers, repeaters, comparators and redstone dust outside adventure, beds, signs in
  every game mode — the server edits, dyes or waxes them —, a cake when hungry, a jukebox with a disc, a composter
  taking a compostable item until it is full, then emptied, a lit candle, a cauldron with a bucket or a bottle, a
  campfire with raw food, redstone ore with anything but a block; a fence takes nothing on the client), items used on a
  block (a block item placed, an axe stripping a log or scraping copper — not with a shield in the off hand —, a shovel
  making a path, a hoe tilling, bone meal on what grows, flint and steel, a spawn egg, an end crystal, a minecart, an
  armour stand, a frame or a painting, an eye on an end portal frame, a brush), an entity's own use (a villager trading,
  an animal's food from the server's `<animal>_food` item tags — CONSUME for an adult, a swing for a baby —, a bucket on
  a cow or a fish, shears, a lead, a name tag with a name, a saddle, riding a horse, a boat or a minecart, an armour
  stand, a frame; players and hostile mobs take nothing) and the item's own use (throwables, a fishing rod, books, an
  empty map, armour put on, buckets and boats on what they meet, a firework while gliding: at once; food while hungry,
  drinks, a bow or crossbow with ammunition, a shield, a trident, a spyglass, a goat horn, a spear, a bundle, an eye of
  ender: held until the button is released). So ender pearls on a chest open it and are not thrown, an axe strips a log
  without placing the off hand's torch, a sword with a shield in the off hand raises the shield (at the air, a block or
  a mob), a full player's bread passes to the off hand. A held snowball is thrown every 4 ticks (one use, then nothing,
  before: the plugin held every item as a bow until the release, and sent a release for it); a meal ends with the
  server's entity event 9 (its finish — the burp, the crumbs — before the use stops), the button still held starting the
  next; a use in progress stops only when the hand's slot or item changes (as `LivingEntity.updatingUsingItem`, with no
  packet), not on any update of the held stack (a pickup, Mending, the shield's wear stopped a bow or a meal). The hand
  swings — first person and `arm_animation` — only where the game's result swings it (`InteractionResult.SUCCESS`: a
  throw, a cast, a book, a placement, a chest opened, a log stripped), never for a sword clicked on stone; a server's
  swing (`SUCCESS_SERVER`: a bed, an adult fed) comes from the server. The placed block shown at once is vanilla's
  `getStateForPlacement` (`src/mineflayer/placementPrediction.ts`, mineflayer-mouse's `blockPlacePredictionHandler`):
  stairs (facing, half, their neighbours' shape), slabs (a completed slab double), trapdoors, fence gates (in a wall),
  buttons, levers and grindstones, torches, signs, banners and heads standing or on a wall, ladders, lanterns (these in
  the clicked face first, then the looking order: `BlockPlaceContext.getNearestLookingDirections`), beds' foot (the head
  is the server's), fences and panes joined to their neighbours, pistons, observers, dispensers, droppers, barrels,
  hoppers, end and lightning rods, amethyst, anvils, furnaces and other blocks facing the player, campfires; a door, a
  chest, a block that needs a support (plants, rails, carpets…) or a click the plugin would put at the wrong position (a
  flower, a torch, a snow layer clicked; a slab completed in place) shows the server's block a round trip later, as the
  wrong one shown before. In single player, Space Squid's guard against a repeated `use_item` (15 ms) is kept per hand
  (its dependency patch), else the off hand's use, sent in the same tick as the main hand's, was dropped (a block in the
  main hand and pearls in the off hand threw nothing). The loop itself was checked against the 26.3 client's own
  `Minecraft` and `MultiPlayerGameMode` (the builds' cached client jar, `javap`). Its unit test (`useItemHands.test.ts`,
  mineflayer-mouse's own `MouseManager`, a 26.1 registry: sword and shield at the air, a block and a mob; pearls on a
  chest, an axe on a log; a held snowball; a bow kept through an update of the same item, a meal ended by event 9 and
  the next one started; a torch clicked on a floor with a wall ahead standing) fails on the former code. Checked
  2026-12-11 in a browser on a scratch vanilla 26.1.2 server (the client on 26.1, RCON setting the scene): an iron axe
  on an oak log with 8 torches in the off hand stripped it (`use_item_on` hand 0 and one swing, the 8 torches kept); a
  diamond sword with a shield in the off hand at that log sent `use_item_on` and `use_item` for each hand and held the
  shield up; 16 ender pearls on a chest opened it, 16 left; snowballs held 560 ms were thrown 4 times, each with its
  swing (one tick more than the 11 the time holds: the headless page's physics catching up). After the review, the same
  way: pumpkin pie on an empty composter composted one pie per click with a swing and no `use_item` (before: `use_item`
  too, eaten when hungry), a snowball clicked on a sign in adventure stayed in the hand (`use_item_on` alone), and a
  torch clicked on the floor 3 blocks ahead with a wall right behind its spot stood (the prediction's own answer for it
  is checked by the unit test); in single player, an in-memory Space Squid (as `squid-check.mjs` joins it) threw the off
  hand's pearl after a main hand's `use_item` in the same tick, which the previous patch of it dropped. Not done: books
  in the off hand open the main hand's (`BookProvider.tsx`), a door's and a chest's prediction, a wall's connections
  (its post until the server's), the boat's busy hands, the item cooldowns' own groups beyond `use_cooldown` and the
  item's id.
- **Using a block** — what a use does to the world, and its sound — is predicted as the game's client does it
  (`src-patches/00NN-block-use-prediction.patch`, 2026-12-11; `src/mineflayer/blockUsePrediction.ts` and
  `blockStatePrediction.ts`, called from the right click's loop in `useItemHands.ts`): `MultiPlayerGameMode`'s
  `performUseItemOn` and `useItem` run the block's and the item's use on the client too, and play their sounds through
  `level.playSound(player, …)`, which the server sends to everyone but that player — before, the player who opened a
  door heard nothing and saw it open a round trip late. Now at once: doors (both halves) and trapdoors open and close
  where a hand opens them (not iron), with their block set's sound (pitch 0.9 to 1); fence gates too, turned towards
  where the player looks when opened; a button is pressed, with its click (a pressed one takes the click without a
  swing); a lever shows its red spark (its state and click are the server's, sent to all, as in the game); a comparator
  changes mode (its click, 0.3, pitch 0.55 or 0.5), a repeater its delay, a cake loses a bite or takes a candle, a lit
  candle is put out by an empty hand, a shovel (`douses_campfires`) douses a campfire with its smoke; an axe strips,
  scrapes or waxes off and a hoe tills and a shovel makes a path by the game's block transformers — a 26.3 server's own
  `minecraft:block_transformer` registry (`registry_data`: its rules run on the client, `rule_based`, `copy_properties`,
  the blocks, tags and offsets of its predicates, the faces it refuses; the item's `block_transformer` component, else
  its default), with their sound and the client's own scrape and wax-off particles (level events 3005, 3004); honeycomb
  waxes (3003; from 26.3 the event is its particles and the honeycomb plays its sound apart, `HoneycombItem.useOn`:
  `levelEventSounds.ts` keeps 3003 silent there, and its guess at the player's own waxing is gone); flint and steel
  lights a campfire, a candle or a candle cake, else sets fire where fire stays (`BaseFireBlock`: on a sturdy top or next
  to what burns, its sides from it; soul fire on soul sand and soil; next to obsidian the server's: a portal may light),
  with its sound — a fire charge the same, its sound the server's, to all —; a bucket takes a source, a waterlogged
  block's water or powder snow (its sound at the player) and empties (the source placed; a waterloggable block's water
  the server's, its sound only — not a double slab, nor a barrier outside creative, whose water goes to the clicked
  face's neighbour, `LiquidBlockContainer.canPlaceLiquid`; seagrass and kelp take it with the sound only —; water
  boiling away in the Nether); a powder snow bucket places with its own sound
  (`SolidBucketItem`), seeds and the like with their block's (`gameplaySounds.ts`). The tables — the transformers for a
  server that sends none (26.1, single player, older versions through Via), the rest for all — are the game's own, read
  from the 26.3 server's classes and vanilla data pack by `node tools/minecraft/use-tables.mjs --out <file>`
  (`DumpUseTables.java`; `official-server.mjs` fetches and checks the pinned server, shared with `creative-tabs.mjs`),
  checked by `lock.json` `client.useTables` (`--check <file>`); they are a chunk of their own (`useTables.json`, 43 KB,
  4.3 KB gzipped) fetched 3 s after the world shows — nothing more on the first join's way; a use before it is predicted
  as before (no block, no sound). The predicted blocks are kept as the game keeps them (`BlockStatePredictionHandler`,
  1.19+): a block the client changes for an action (a use, a placement, a dig's broken block — mineflayer's) keeps its
  server state with that action's sequence; the server's updates of it only replace that state (mineflayer's
  `block_change` and `multi_block_change` through `bot._blockStatePredictions`, its dependency patch) until the action's
  acknowledgement (`block_changed_ack`), when the block takes the server's state if it differs — a use the server refused
  (spawn protection, reach, a plugin) rolls back — and the player goes back where it stood if that block now holds it
  (not after a teleport). As in the game, nothing else ends a prediction — no timer: an acknowledgement held up behind
  chunks on a slow link, or by a stalled page, leaves the block as predicted until it comes. The bucket in the hand is
  filled or emptied at once too (`ItemUtils.createFilledResult`; one of a stack: the stack less one; in creative it
  stays), so a held click alternates as the server does. Space Squid (single player, a LAN world) now acknowledges every
  action as the game's server does, once its block changes are sent (its dependency patch): `use_item_on` and
  `use_item` — a door's two halves sent first, an item's use (a bucket's) awaited — and each dig's start, abort or
  finish, refused or not (it acknowledged survival digs only: a creative dig's predicted air hid the server's later
  updates of that block — water flowing in, a guest's block); a bucket's fill and empty sounds go to everyone but its
  user, whose client plays them. Space Squid does only some of these uses, so in its worlds (`miscUiState.flyingSquid`)
  only those are predicted — doors, trapdoors and fence gates opened (a gate not turned), flint and steel's fire, a
  water or lava source taken or poured — and the others are left to the click as before (no sound, nothing shown and
  then taken back). Its unit test: the store (an
  acknowledgement ends its own actions only, with the server's last state; a block predicted twice keeps its first
  server state; no move back after a teleport). Checked 2026-12-11 in a browser on a scratch vanilla 26.3 server (dev
  server, RCON for the scene, two guests, B an operator): A opening an oak door, pressing a stone button, stripping an
  oak log with an iron axe, filling a bucket at a water source — each shown before the server's update came (0.15 to
  0.45 s before it in the headless page), its sound played by A's client (`block.wooden_door.open`,
  `block.stone_button.click_on`, `item.axe.strip`, `item.bucket.fill`), none of them sent to A by the server, each sent
  once to B; the log stripped with its axis kept; a door inside spawn protection opened at once, then closed again at
  the acknowledgement. The water bucket emptied on the ground showed its water and sound at once, but the check's click
  lasted two uses and the second, with the bucket still full on the client, played the emptying again where the server
  filled the bucket — hence the hand's bucket now changed at once. Checked again in a browser the same day, the
  scratch server behind a link of 85 KB/s each way with 50 ms of latency (a scratch TCP pacer in front of it, the dev
  server's gateway joining through it; a normal world): as soon as the world showed, while its chunks streamed (21
  before it showed, 43 more in the next 19 s), the server's answers were held 15 s and the guest placed a stone and broke
  a block in creative — both stayed as predicted the whole time, their acknowledgements came 13.9 to 14.2 s after the
  actions, no rollback and no move back (the 10 s timer this package first had would have undone both); then, in
  survival on a stone platform, one click each: a water bucket on the floor — the water shown 1.1 s before the server's
  update, `item.bucket.empty` played once by the client and not sent by the server, the hand's empty bucket at once and
  kept — and on a double slab — the water at once on the slab's top neighbour, the same on the server, the slab kept.
  Space Squid: `node tools/minecraft/squid-check.mjs <client tree>` checks a creative
  dig, a door's `use_item_on` (its two halves) and a water bucket's `use_item` each acknowledged after its block changes,
  and the bucket's sound not sent to its user. Not checked in a browser: Space Squid, a 26.1 server (the table's
  transformers), the Nether's boiling water, fire. Not done: Space Squid performing the other uses (the transformers,
  buttons, levers, comparators, repeaters, cakes, candles, campfires, waterlogging, the gate's turn); the
  candles' smoke when put out, a lever's state (as in the game, the server's), the transformers' `update_from_neighbors`
  (their properties copied, as the game's tables give them), the client-side states the game also predicts for sweet
  berries and glow berries picked, a respawn anchor charged and redstone dust toggled, a seed's or a powder snow's block
  shown before the server's (their sound is), the honeycomb's sound split assumed from 26.3 (no 26.2 jar read).
- **Combat** plays as vanilla's client does (`src-patches/0018-combat-feel.patch`, 2026-12-10): the attack strength
  (`src/mineflayer/attackStrength.ts`, `combat.ts`: 20 / the `attack_speed` attribute the server syncs with the held
  item's modifiers — a sword 12.5 ticks —, restarted by an attack, a swing at air and another item in the hand; none
  before 1.9, which has no attack cooldown) is drawn under the crosshair or right of the hotbar, under an open screen as
  the hotbar (Options > Video Settings: Attack Indicator, `options.attackIndicator`; the labels are vanilla's English
  texts, which `translate()` hands to the language layer, their lang keys noted beside them: `options.attack.crosshair`,
  `options.attack.hotbar`, `options.off`, `options.damageTiltStrength` and its `.tooltip`; `icons.png`'s sprites, the
  art of the later ones), its full sprite over a living entity; the crosshair shows in first person only (in spectator
  mode only over a container) and inverts the world under it — put beside `#ui-root`, whose scale transform makes a
  stacking context, with `mix-blend-mode: exclusion`, which is the game's ONE_MINUS_DST_COLOR, ONE_MINUS_SRC_COLOR blend
  —, and the client's item-use bar under it is gone. The server's sprint stop after a sprint hit reaches the player's
  sprint state; the sprint comes back while the sprint key is held (a W-tap with Ctrl held sprint-hits again), a
  double-tapped one ends; a hit on a player or a vehicle slows the attacker (×0.6) and stops the sprint on the client
  too (vanilla's hurtClient). mineflayer-mouse's patch: one swing per press at air, at a breakable block out of
  mineflayer's dig reach (`canDigBlock`; both a miss: 10 ticks of miss delay outside creative) or in adventure/spectator
  mode; a block that does not break (bedrock, barrier) swung at every tick, that held swing ended when the button is
  released or the cursor moves to an entity. The arm swing lasts the game's 6 ticks (shorter with Haste or Conduit
  Power, longer with Mining Fatigue, or the item's `swing_animation`), and a held one (mining) makes the game's short
  half swings (renderer patch, `src/three/handSwing.ts`); the player's own model, seen in third person, starts its swing
  over at the game's interval too (half of that duration in whole ticks, `src/entities.ts`). Getting hurt tilts the
  camera as vanilla's bobHurt does (from the hit's side given by `hurt_animation`, -sin(f⁴π)·14° over 10 ticks, one
  state that `hurt_animation`, `damage_event` and a health drop each set again; Options > Accessibility Settings: Damage
  Tilt), with its death roll; a creative player gets the explosion knockback the server sends (mineflayer's physics left
  it out). Checked on FC2M2 (headless, 3 fps): a swing at air sets the miss delay (10) and draws the indicator's bar;
  the crosshair inverts the canvas under it (a (204,204,255) particle under its white line comes out (51,51,0)) and is
  gone in third person; the Hotbar indicator sits 6 GUI pixels right of the hotbar, 2 above the bottom; a player hurt
  with `hurt_animation` yaw -26.6° tilts about the axis (0.45, 0, 0.89) of the camera (measured ratio 0.52, tan 26.6°
  being 0.50), yaw -0.1° a pure roll, over about 300 ms; the Hotbar indicator is drawn over the world (z-index 8) and
  under the pause screen (1, its full-screen layer on top). The sprint stop, the W-tap and the hit's slowdown are
  covered by the client's unit tests (`combat.test.ts`) only: the test players spawned apart; the mouse patch's swings
  (bedrock held then a mob under the cursor, a block out of reach, adventure) by a Node check of the patched package
  with a stand-in bot.
- **Spears and the 26.x weapon components** (`src-patches/00NN-spears-and-default-components.patch`, 2026-12-11, with
  its mineflayer-mouse and minecraft-renderer changes; read in the 26.3 client jar with javap: `Minecraft.startAttack`
  and `continueAttack`, `MultiPlayerGameMode.piercingAttack`, `Player.cannotAttackWithItem`,
  `LocalPlayer.raycastHitResult`, `AttackRange`, `ProjectileUtil.getHitEntitiesAlong` and `getManyEntityHitResult`,
  `PiercingWeapon`, `KineticWeapon`, `Item.use` and `getUseAnimation`, `ItemStack.onUseTick`,
  `LivingEntity.onKineticHit`; the server's `handlePlayerAction` and `handleAttack`). A server sends a stack's components
  only where they differ from its item's, so a plain spear carried none of its `attack_range`, `kinetic_weapon`,
  `piercing_weapon`, `swing_animation` (26.3: `attack_animation`), `minimum_attack_charge` and `use_effects`: its left
  click sent an entity attack, which the server drops for a piercing weapon (`handleAttack`), so a spear never hit; it
  reached 3 blocks, dug blocks, swung for 6 ticks and was not raised on Use.
  - **The defaults** are the game's: `tools/minecraft/item-tooltip-data.mjs` also writes each item's default value of
    those components in `itemTooltipData.ts` (`ITEM_COMPONENT_DEFAULTS`, and `ITEM_COMPONENT_BASE`, the value the other
    items share: the whack of 6 ticks, `UseEffects.DEFAULT`; an item without a component that has a base is written
    with `null`, none, not given the base). `DumpItemTooltipData.java` reads them whole, field by
    field, from the items once bound to the vanilla data pack (`WorldLoader`, as `DumpCreativeTabs.java` does); the tool
    puts them in the shape a stack carrying one has in the client, field by field against the client tree's
    minecraft-data `SlotComponent` types of that version (a type or a field count that does not match stops the run).
    The seven spears' values are the same in 26.1.2 and 26.3 (the same dump compared on the 26.3 server; only the name
    `attack_animation` and 26.3's `interact_animation` differ). `src/mineflayer/itemDefaults.ts`
    `effectiveComponent(stack, name)` is `ItemStack.get`: the stack's own, none when the stack removes it, else the
    item's default, 26.3's `attack_animation` being 26.1's `swing_animation`; it gives the table to the renderer too
    (`setItemComponentDefaults`, read by its `itemComponent`: `useAnimationOf` — a `kinetic_weapon` makes a SPEAR use,
    as `Item.getUseAnimation` — and `swingTypeOf`). The main bundle grows by 10 KB, 1.7 KB gzipped (the table 7 KB,
    0.8 KB): about 20 ms of a first join at 85 KB/s, measured on the files, not in a browser.
  - **The attack button** (`src/mineflayer/itemAttack.ts`, through mineflayer-mouse's new settings `itemAttack` and
    `itemAttackRange`): below the held item's minimum charge (a spear's 1, a full attack strength:
    `bot.cannotAttackWithItem` in `combat.ts`, which keeps the strength) a press does nothing, not even a swing; a
    piercing weapon stabs instead of attacking an entity or digging — the player action STAB (7, 8 from 26.3), the attack
    strength restarted (`Player.onAttack`), the arm's stab for its `attack_animation`'s 13 to 23 ticks, the weapon's
    attack sound (`item.spear.attack`, the wooden spear's own) —, and the server hits what lies along its range. Held,
    the button digs nothing (`blockBreaking.ts`: `continueAttack` returns for a piercing weapon), nor misses. While an
    item is in use (any: a spear charging, food, a shield), the button does nothing — no attack, stab or digging —, as
    `Minecraft.handleKeybinds` drops its clicks while `LocalPlayer.isUsingItem` (the server's STAB does not check it).
  - **Reach** (`reach.js` `pickAlongAttackRange`, `LocalPlayer.raycastHitResult`): the active item's `attack_range`
    picks first — along the look from its minimum reach to its maximum (2 to 4.5 for a spear, 2 to 6.5 in creative; the
    player's own motion along the look added), each box grown by its margin (0.125) unless a block hides its centre,
    the nearest hit; a block before the minimum reach or in the way is the target within the block range; nothing
    there, the usual pick (an entity within 2 blocks is found that way, unless a block is behind it within the
    spear's reach, as in the game). The right click uses an entity so picked only within the entity interaction range
    (`Minecraft.startUseItem`: `Player.isWithinEntityInteractionRange(entity, 0)`, its box from the eye, 3 blocks, 5 in
    creative; `useItemHands.ts`): farther, no `use_entity` — a villager does not trade, a horse is not mounted —, the
    held item is used (the spear raised).
  - **The charge** (`kinetic_weapon`): the weapon's use sound as its use starts (`Item.use`: `item.spear.use`); on the
    server's kinetic hit (entity event 2, `KineticWeapon.damageEntities`) the weapon's hit sound at the entity that hit
    (at most every 10 ticks; the player's own use, another's held item in its used hand) and, for the player, the
    first-person dip (`SpearAnimations.hitFeedbackAmount`, the renderer's item model context `kineticHitTicks`). The
    damage, knockback and dismount are the server's alone (`ItemStack.onUseTick` runs `damageEntities` on the server
    only). The raise (`SpearAnimations.firstPersonUse`) and the use's full speed with sprinting allowed
    (`movementWhileUsing.ts`) now come from the defaults; the trident's raise and shake were already drawn.
  - **Tests**: `combat.test.ts` (a plain iron spear: refused below full strength, then STAB 7 — 8 with 26.3's ids —,
    no attack, the strength restarted; nothing while an item is in use), `blockBreaking.test.ts` (a stone spear held at
    a block: one STAB, nothing dug), `targeting.test.ts` (a plain spear's reach: 4.3 and 4.6 hit, 4.7 not, creative 6.5,
    a block behind a close mob), `useItemHands.test.ts` (a right click at a mob picked 4 blocks off: the spear raised,
    no `use_entity`).
  - **Checked** (headless, a scratch vanilla 26.3 server, the client's 26.3 path, a guest holding a plain iron spear —
    no component on its stack; two runs): a husk 3.8 blocks away is targeted with the spear, not with an iron sword; a
    press two ticks after taking the spear sends nothing; at full strength STAB (8) goes out, no attack packet, the arm
    stabs (its matrix turns and comes back) and the husk loses 2.94 health (3 less its armour: the server's own hit,
    beyond the bare hand's 3 blocks); held at the ground, one STAB and nothing dug; on Use the spear is raised (the
    first-person matrix leaves the plain item arm) with `item.spear.use`, `item.spear.attack` on each stab; sprinting
    into a husk 8.5 blocks off while charging, the server's kinetic hit takes 5.9 health and its entity event 2 for the
    player plays `item.spear.hit` and starts the dip; a trident on Use is raised and shakes. No page error, no request to
    another host. Not seen in a browser: the riptide spin (the run's trident in the rain was not launched: the rain had
    just started), the 26.1 path (its STAB id 7 is in the unit tests), single player (no spears in Space Squid's
    1.21.4), FC2M2.
  - **Not done:** the interaction swing (`interact_animation`, 26.3: a right click's swing) is still drawn with the
    attack animation's type and length (the renderer's swing has one type, the held item's); an item with an
    `attack_range` but no piercing weapon (none in the game) still attacks an entity closer than its minimum reach
    (`AttackRange.isInRange` in `startAttack`); another player's or a mob's kinetic hit is heard with the item of the hand
    its living entity flags say it uses, else its main hand's.
- **Breaking a block** goes as in the game's client (`src-patches/0029-mining-progress.patch`, 2026-12-11;
  `src/mineflayer/blockBreaking.ts`, MultiPlayerGameMode's start/continue/stopDestroyBlock): the progress grows each
  tick by that tick's own rate (the game's `getDestroyProgress`, summed in single precision), so a jump (5× slower in
  the air), a landing, the eyes leaving the water or an effect changes the pace and no longer starts the block over —
  mineflayer-mouse timed a dig from its start and restarted it whenever its time changed, so a player jumping or bobbing
  at the water's surface could not mine. The dig starts over only for another block or another held item (the game's
  `sameDestroyTarget`: the item and its components, not its count); the finish goes at the tick the progress reaches 1,
  the block broken locally then, and the next block waits 5 ticks (`destroyDelay`, counted only while the attack is held
  on a block, so a click soon after a break spends what is left); a block whose first tick is enough breaks at its start
  without that delay (the finish sent too, as before: Space Squid breaks a block on the finish only, a vanilla server
  acknowledges it), in creative every block at its start (the start alone) every 5 ticks. The arm swings each tick of
  the attack, as the game sends it; a dig stopped (released, the crosshair on air or an entity) restarts the attack
  strength (`stopDestroyBlock`). The packets are mineflayer's `dig` in a manual mode (`patches/mineflayer@8.0.0.patch`:
  no timer, `bot.finishDigging()`, `bot.digProgress()`), the tick's rate prismarine-block's `digProgress` (`digTime`
  derives from it). The eyes in water are the game's test at the pose's eye height (`isEyeInWater`): the eye under the
  water's surface in its block — 8/9 of a source, (8 − level)/9 of flowing water, the whole block under more water;
  waterlogged blocks, kelp, seagrass and bubble columns hold a source — from 26.1 the eye itself, 1.13 to 1.21 the eye
  1/9 lower, before 1.13 the old `isInsideOfMaterial` (the block's name only before). Efficiency is the
  `mining_efficiency` attribute a 1.21+ server syncs with the tool's modifier, else the enchantment's level² + 1 (single
  player: Space Squid sends no attributes); `submerged_mining_speed` is read under the name the client's protocol data
  now gives it (`makeOptimizedMcData`'s attribute ids). Those attributes must not go stale (the same patch,
  `entities.js`): a respawn drops the player's attribute modifiers unless the packet keeps them (the game's
  `handleRespawn`, `KEEP_ATTRIBUTE_MODIFIERS`) — after a death the server sends again only those that change, and a dead
  player's Efficiency modifier made the next digs finish too early for the server (ghost blocks) — and the player's
  entity goes back into mineflayer's list after a dimension change's world switch, where its later attributes, effects
  and metadata reached a stray entity instead. A death no longer removes every dig listener either (mineflayer's
  `digging.js` did: no break sound nor particles after the first death). Checked 2026-12-11 on a scratch vanilla 26.1.2
  server (client 26.1, the dev build in a browser slot): the block under the feet mined while jumping without a stop —
  stone with a wooden pickaxe one start and one finish 85 ticks apart (7 on the ground), dirt under Mining Fatigue 192
  (16) — and broken by the server; an Efficiency V pickaxe (attribute +26) on stone 2 ticks, under water 113 ticks after
  the 2 left of the previous dig's delay, the server's air back within 0.3 s each time (no delayed destroy); killed
  holding the Efficiency V pickaxe then respawned, the modifier gone and the dig listeners kept, stone with a new stone
  pickaxe in its own 12 ticks, broken by the server 0.25 s after the finish. Not done: no attack while an item is used
  (the game skips startAttack/continueAttack then), the hit sound every 4 ticks and the crack particles each tick of a
  dig (one particle per crack stage), the boat's exemption from the eyes-in-water test.
- **Spectator mode** as the game's (`src-patches/0058-spectator.patch`, 2026-12-11: the client's
  `src/mineflayer/spectatorMenu.ts`, `spectatorLocalServer.ts`, `src/react/SpectatorHotbar.tsx`; checked against
  vanilla's SpectatorGui and SpectatorMenu and the 26.1.2 server's handlers). The spectator menu in the hotbar's place:
  a hotbar key or the middle mouse button opens it, a key selects a slot and the same key again uses it, the wheel moves
  the selection over the usable slots, the middle button uses the selected one; Teleport to Player (the player list's
  listed players, spectators left out, in their UUIDs' order as Java compares them, their faces from their skins through
  the texture proxy, else their default skin), Teleport to Team Member (each team with such players, its colour behind a
  random member's face; disabled without one), pages of 7 then 6 with the previous and next page's slots, Close; each
  usable slot's key under it, the selected item's name or the page's prompt 35 GUI pixels over the bottom, in the game's
  language (`spectatorMenu.*`); shown 3 s after the last selection, then fading out over 2 s while it slides down, as
  vanilla's. A player is teleported to with `spectate` (the menu stays open, as the game's). With the menu closed, the
  wheel sets the flying speed ("The player's movement"). A click on an entity views through it: 26.1 sends
  `spectate_entity`, 26.2 and later `spectator_action` with the entity's id + 1 (an `OPTIONAL_VAR_INT`, where 0 is none;
  the server refuses an attack from a spectator), older versions the attack, which their servers take so; no swing. The
  sneak key gives the view back (the server's, from the input's shift). The camera packet now follows an entity: the
  client read its own entity from `bot.player`, which mineflayer leaves unset for the player itself since 1.19.3 (the
  handler threw). Space Squid (single player for guests) does the server's side: a spectator hits nothing, a click views
  through the entity (the player kept within 16 blocks of it, its chunks sent), sneaking, the entity gone or another
  game mode give the view back, `spectate` teleports. Unit tests: `spectatorMenu.test.ts` (keys, pages, wheel, middle
  button, the `spectate`, `spectate_entity` and `spectator_action` packets). Browser check of the dev build on a scratch
  vanilla 26.1.2 server with a second player in a team: the menu opens, selects and teleports (0.5, -58, 0.5 → the
  player's 40.5, -60, 40.5), Close, middle button, wheel to Teleport to Team Member and its team page, the wheel's
  flying speed with the menu closed (0.05 → 0.055), a click on a pig gives the server's camera on it and sneaking gives
  it back; no request outside the site. Space Squid's side by a Node run of the tree's Space Squid (camera on a pig
  without harm, back on sneaking, a hit again in survival). Not done: touch screens and gamepads (vanilla has neither
  for it), a resource pack's spectator sprites (the bundled ones are drawn).
- **Sneak, sprint and Shift out of a vehicle** reach the server as the game sends them
  (`src-patches/0006-entity-action-ids.patch`: dependency patches of mineflayer and Space Squid, 2026-12-10). mineflayer
  wrote the `entity_action` (player command) actions by their 1.8-1.21.5 numbers, which 1.21.6 renumbered: on 26.1
  releasing Shift told the server "start sprinting" (the sprint flag then stayed on: no critical hits, walking drained
  food as sprinting does), real sprinting arrived as start/stop riding jump, and the sneak press as stop sleeping. The
  actions now go by the protocol's names (start/stop_sprinting, start_riding_jump), which every version's mapper has;
  the sneak action only where it exists, up to 1.21.5 (minecraft-data `sneakUsesEntityAction`), the shift of
  `player_input` alone after. Shift in a vehicle (1.21.3+) is that shift held, as the game does — the client sent
  `player_input` with only `jump`, which never dismounts —, also on a mount the client's physics does not move (a horse,
  a pig: no movement packets there, but `player_input` each tick it changes, as the game's LocalPlayer);
  `bot.dismount()` holds it until the server lets the player off (or 3 s), then releases it — unless it was set again
  meanwhile (a Shift pressed in between stays down: any other `setControlState('sneak', …)` takes it over). Before
  1.21.3 Shift still dismounts through `steer_vehicle`'s flag. Space Squid (single player: the in-page client hands it
  packets as objects, unserialized) compared the numbers only: it reads the names the client now writes (and the numbers
  still), and the shift of `player_input`, as the game's server does from 1.21.6 on (its handlePlayerInput) — a 1.21.6
  world, the 1.21 that Create World offers, gets no sneak action at all —; else its player would never crouch: a
  Shift-click against a chest would open it instead of placing a block. Up to 1.21.5 both arrive, only a change is
  applied. A guest of a shared world, whose packets it decodes, crouches likewise. Checked on a scratch Paper 26.3 with
  ViaBackwards, with a 26.1 client (mineflayer as built, in Node) and the unpatched one beside it: another player sees
  the crouch flag while Shift is held and no sprint flag after it (unpatched: sprint flag on), the sprint flag while
  sprinting; 6.5 m walked after a sneak cycle cost no food (unpatched: +0.66 exhaustion, the sprint's 0.1 per metre); a
  falling hit after it is a critical hit (unpatched: none); Shift leaves a minecart, a boat and a saddled horse within
  100 ms (unpatched: never); `bot.dismount()` leaves a minecart and releases Shift, and a Shift pressed right after the
  call stays down past the 3 s; with a 1.21.4 client (sneak action and `player_input`) all of it likewise. Space Squid
  run in Node on a 1.21.6 world, a 1.21.6 client joining it: its player crouches while Shift is held and stands up after
  (a decoded `player_input`, no sneak action); its handler given the in-page client's objects: the same, and the sneak
  action with the same shift up to 1.21.5 sends the flag once. In the page (Chromium, real keys, on Paper): Shift, W +
  Ctrl and Shift on a minecart write `player_input` shift, start/stop_sprinting by name, and the server's player leaves
  the minecart; single player in the page was not run. A ridden horse's own controls and jump: "Vehicles and mounts"
  below.
- **Vehicles and mounts** are driven as the game drives them (`src-patches/0035-vehicles-26-1.patch`, 2026-12-11:
  dependency patches of mineflayer, `@nxg-org/mineflayer-physics-util` and minecraft-renderer; `src/boatRenderHints.ts`,
  `src/appViewer.ts`, `src/react/JumpBar.tsx` with `XPBarProvider.tsx`; checked against the 26.1 client and server jars,
  decompiled). The game's client moves the vehicle it drives itself (Entity.isLocalInstanceAuthoritative) and sends its
  position each tick in `vehicle_move`, which the server only replays with its collisions; the client's local boat and
  horse physics ran for 1.17.1 alone, so on 26.1 a boat or a horse never moved, and a pig, a camel, a strider, a happy
  ghast or a nautilus had no physics at all. Now, from 1.17.1 on: any boat or raft, with or without a chest (each type's
  own box, not a player's), its first passenger driving it — paddles (`steer_boat`) every tick, the rider turned with
  the boat and kept within 105° of it; and the mounts, each as its class (`HorsePhysics` with a `MountKind` in its
  `HorseState`): horses, donkeys, mules, skeleton and zombie horses (AbstractHorse: half-speed strafing, a quarter
  backwards, the speed and jump strength attributes, the charged jump — the charge LocalPlayer counts,
  `start_riding_jump` with floor(charge × 100) on release, the jump on the next tick on the ground, with its forward
  impulse; rearing stops it), camels (and camel husks: +0.1 speed while the rider sprints, the charge a dash of 22.2222
  × charge × speed along its look and a 55-tick cooldown, no move while it sits or stands up, forward standing it up),
  pigs on a carrot on a stick and striders on a warped fungus on a stick held in either hand (always forward, 0.225 or
  0.55 — 0.35 cold — of their speed, the boost the server syncs as `boost_time`, 1 + 1.15 sin(t/total π); the strider
  standing on lava sources' half-block floor and rising out of deeper lava), harnessed happy ghasts (flying where the
  rider looks, jump to rise, no gravity, its yaw catching up 8 % a tick) and saddled nautiluses (swimming where the
  rider looks, 0.0325 × speed in water, a dash of 1.2 × charge × speed, 40-tick cooldown) — the vanilla travel of each
  (friction-influenced ground speed, air, water with the horses' floating, lava, the step height at least a block), the
  saddle counted only where the game counts it (the 1.21.5+ saddle slot, each class's canUseSlot: a tamed adult horse,
  donkey or mule, any skeleton or zombie horse, an adult camel or camel husk, tamed or not — Camel.isTamed is always
  true —, an adult pig or strider, a tamed adult nautilus; never a llama); a horse that is not rearing lets go of the
  stand sliding its rider's jump allowed (AbstractHorse.tick), so a rearing horse stops under its rider again. The rider
  sits where Entity.positionRider puts it (1.20.2+): the 26.1 passenger attachment of each vehicle (horse 1.44375,
  donkey 1.1125, pig 0.86875…, a camel's two seats, a happy ghast's four, the boats' two and a chest boat's 0.15
  forward) less the player's own 0.6. `vehicle_move` carries the vehicle's ground flag (1.21.2+); a passenger of a
  vehicle it does not drive sends its look each tick and its input when it changes, never the server's position back (it
  did); the server's corrections (`vehicle_move`), its teleports of the vehicle and its velocity are taken, its other
  position updates of the driven vehicle are not (as the game's ClientPacketListener); every correction is taken and the
  vehicle stays driven (the client gave up its local physics after 3 corrections a second). The rider's sprint goes
  after the vehicle's move, only where the vehicle can sprint (a camel); `stop_riding_jump` is never sent (the 26.1
  client does not). The renderer draws the driven mount under the camera less the rider's seat
  (`localVehicleSeatOffset`), its yaw the rider's where the game sets it so (a camel sitting or standing up keeps its
  own: Camel.getRiddenRotation); a pig's or strider's boost of no time (never synced) is no boost; riding a mount that
  can jump, the jump bar (the game's `hud/jump_bar_*` sprites: charge, or the cooldown) takes the experience bar's
  place, as Gui's JUMPABLE_VEHICLE bar. Unit tests: `vehiclePhysics.test.ts` (a boat's 0.4 blocks a tick on water and 2
  on ice, a horse's walk and full jump, a pig with and without boost, a wild camel's dash and cooldown). Checked without
  a browser by `node tools/minecraft/vehicles-check.cjs --tree <client tree> --server-dir <scratch folder>` (the tree's
  patched mineflayer and physics-util as a 26.1 client of a scratch vanilla 26.1.2 server it starts and stops, 1.5 GB of
  heap; 90 s; `--running <log> --rcon-password <p>` for a scratch server already running; it refuses the live servers'
  ports and a folder or log outside `/tmp/orthros-scratch/`), 15/15, every vehicle's server position equal to the
  client's after the drive and no "moved wrongly" or "moved too quickly": a horse (0.3 speed: 0.648 block a tick; a full
  charge 3.97 blocks up with 0.8 jump strength; taken back after a /tp of it), a boat on water (15.3 blocks in 55 ticks,
  turning), a chest boat on packed ice (46.6 blocks), a pig (boost synced), a wild sitting camel stood up, walked and
  dashed (10.8 blocks on an 86 % charge), a happy ghast flown up, a strider on lava, a tamed nautilus underwater; the
  same 15/15 (a tamed camel then) on a scratch copy of FC2M2's Paper 26.3 with its ViaVersion and ViaBackwards 5.12.3
  (the client speaking 26.1 through them), no warning in its log. In the page (Chromium, the dev build, real keys, the
  scratch vanilla server through the dev Orthros server's gateway): W drives a horse (19.4 blocks, server position
  equal) and a boat (15.9), Space charges the jump bar (127 of 182 pixels after 400 ms) and jumps (2.4 blocks released
  after some 15 ticks: the charge falls back to 0.8 after its 10th tick, as the game's), Shift leaves the horse, no
  "moved wrongly", no page error; a wild camel (no Tame tag) walks with W (8.2 blocks) and dashes with a charged Space
  (14.7), its server position equal, the jump bar shown, no warning. The mount's hearts in the food bar's place are "The
  player's bars"', its inventory key "Screens the inventory library lacked"'. Not done: boats' bubble columns, Space
  Squid single player (no riding at all).
- **The player's movement** (`src-patches/0017-movement-physics.patch`, 2026-12-10, checked against the 26.3 jar's
  bytecode with javap): the client predicts its own player with `@nxg-org/mineflayer-physics-util` (a dependency patch),
  which the server only checks, so a wrong prediction is pulled back by Paper. minecraft-data's id table of the
  attributes packet (1.21 to 26.1: 31 names for 35 attributes in 26.1) misnamed every attribute from id 20 on:
  `makeOptimizedMcData.mjs` rebuilds it in the registry's order (each version's own `attributes.json`, 1.21 on; a known
  attribute keeps its old name, `generic.movement_speed`…; the build stops when the count differs). The physics reads
  the server's attributes under any of the protocol's spellings (movement speed with its modifiers — the server's sprint
  modifier replaced by the local sprint's, Speed and Slowness counted once —, sneaking speed, movement and water
  movement efficiency, step height, jump strength, gravity, scale), and without them (single player's server sends none)
  vanilla's defaults and effects. Restored as vanilla's: soul sand and honey slow down in 1.21+ (speed factor of the
  feet's block, else the one under, lerped by movement efficiency, 0 by default), the block under the feet taken 0.5
  below the feet (ice under a slab is slippery), slime slows a walker, every bed bounces (only when falling; 0.75 of the
  fall on a 26.2+ server — its status' version —, 0.66 before), the nether's lava pushes faster, lava's height by its
  level; weeping, twisting and cave vines and an open trapdoor over a ladder facing its way are climbed; powder snow
  holds a player with leather boots (climbed with jump, gone down through when sneaking) and catches a fall (its shape
  after 2.5 blocks of fall, tracked, none while flying); scaffolding is entered from the side, climbed with jump, stood
  on (the top of the one below inside a column), and gone down through when sneaking (its shape from the player's height
  and sneak, as vanilla's collision context); in thin water or shallow lava on the ground, jump is a jump (it only swam
  up), and shallow lava has its own drag; sneaking at an edge also stops a diagonal move into a corner or notch (and
  while just above the ground); creative and spectator flight at the abilities' flying speed (half the speed it was:
  10.9 m/s, 21.8 sprinting; spectator's 0.1 base was 8 times vanilla's), the mouse wheel changing it in spectator
  (±0.005 for each of the hotbar wheel's steps — Scroll Sensitivity, Discrete Scrolling, a touchpad's moves added up —,
  0 to 0.2, the interface hidden or not: controls.ts); Blindness stops a sprint and prevents one (its effect name was
  misspelt); the boots (leather on powder snow, Depth Strider, Soul Speed) and the leggings (Swift Sneak) read from the
  player window's armour slots, feet 8 and legs 7 (the boots were the helmet: mineflayer's `entity.equipment` of its own
  player is head-first), with a 1.20.5+ item's enchantments from its `enchantments` component (only old NBT ones were
  read; every enchantment was read as Soul Speed's level); without the server's attributes (single player), Soul Speed's
  location effect (+0.0405 speed, +0.0105 a level above the first, no slowdown on soul sand and soil; it starts on one
  and lasts in the air, as vanilla's enchantment) and Depth Strider's water efficiency (a third a level) as a vanilla
  server applies them; a stalled page catches up to 10 ticks a frame (it caught up none: the player fell behind the
  server's time and was pulled back). The field of view: "Controls". Unit tests: `movementPhysics.test.ts` (a small
  world: soul sand with and without Soul Speed boots, leather boots on powder snow, scaffolding, thin water, the
  server's attributes). Browser check of the dev build: creative flight 0.539 block/tick (10.8 m/s), 20.3 ticks/s over a
  300 ms stall, the wheel 0.05 → 0.055 in spectator; in single player (1.21.4), barefoot sinks into powder snow, leather
  boots equipped (feet slot) climb a 3-block column with jump and stand on it, Soul Speed III boots (set by the creative
  inventory: Space Squid's `/enchant` writes NBT, which 1.20.5+ items do not carry) on soul sand move at 0.1615 (0.1 +
  0.0615); on FC2M2 (26.1 through ViaVersion) the movement speed attribute under its id 22, sprint 0.13, no correction
  from the server, no "moved too quickly".
- **An item in use, the elytra and Riptide** (`src-patches/0066-use-movement-elytra-riptide.patch`, 2026-12-11; read in
  the 26.3 client jar with javap: `LocalPlayer.aiStep`/`modifyInput`/`isSlowDueToUsingItem`/`canStartSprinting`,
  `KeyboardInput`, `UseEffects`, `Item.Properties.spear`, `TridentItem`, `LivingEntity.checkAutoSpinAttack`,
  `Entity.isInRain`, `Level.precipitationAt`, `FireworkRocketEntity`).
  - *The item in use* slows the player once, in the physics, as `LocalPlayer.modifyInput` does. Before, the slowdown was
    applied twice: the physics took 0.2 of the input whenever mineflayer's `usingHeldItem` was set, and `controls.ts`
    pulsed the movement keys one tick in five. That made about 4 %, jerky. `usingHeldItem` was also set by an instant
    use (seeds, a snowball, a bucket) and cleared by any entity's status packet. Now the physics
    (`@nxg-org/mineflayer-physics-util`'s dependency patch) reads `bot.itemUseMovement`
    (`src/mineflayer/plugins/itemUseMovement.ts`): the player's own use session (`LocalPlayer.isUsingItem`, any held
    use — food, a bow, a shield, a spyglass, a goat horn, a trident, a brush, a bundle, an eye of ender — until its
    release, the server's end or entity event 9) and the used stack's `use_effects` (its component, else its item's
    default — the game's, dumped: a spear's full speed with sprinting allowed, "Spears and the 26.x weapon components"
    —, else `UseEffects.DEFAULT`: 0.2, no sprint; `movementWhileUsing.ts`). The
    multiplier scales the input itself, before its length is capped, so a diagonal walk is slowed as vanilla's (0.2 ×
    0.98 × √2 of a free diagonal walk, the physics had 0.2). No sprint starts while an item is used (unless its
    `use_effects` allow it); a sprint already going on goes on (`shouldStopRunSprinting` does not look at the item; the
    key pulse and the forced sprint stop of `controls.ts` are gone). A passenger is not slowed. mineflayer's
    `usingHeldItem` is cleared only by the player's own entity event 9. A stack's own `consumable` component (1.21.2+)
    gives its meal's time and animation; an ominous bottle is drunk.
  - *The elytra's glide* is told to the server: the physics starts the glide (jump pressed in the air with an elytra
    worn), and `src/mineflayer/elytraStart.ts` sends `START_FALL_FLYING` in the same tick, before its movement packet,
    as `LocalPlayer.aiStep` does. Before, the glide was the client's own: rockets did nothing, a landing hurt as a fall,
    the others saw no glide. The server then glides the player too and ends the glide on landing (its flag 0x80, which
    the client follows). Until its answer comes (a round trip and a tick, at least 400 ms), an older flag of the
    player's (a sprint's) does not end the glide: mineflayer's pending-confirmation guard. A refusal received during
    that wait ends the glide once the wait is over. A rocket's boost lasts as long as its rocket (the client's
    `FireworkRocketEntity` pushes its glider each tick it exists): it ends on the rocket's `entityGone`, bounded by its
    longest lifetime of 10 × (flight + 1) + 11 ticks, the flight read from the stack's `fireworks` component (1.20.5+;
    only old NBT was read). Single player (Space Squid, its dependency patch): `START_FALL_FLYING` answered as the
    game's server answers it (`canGlide`: in the air, no Levitation, an elytra in the chest slot that one more use does
    not break, not in water; else the flag sent off), the flag 0x80 sent to the player itself; the glide ends on the
    ground; while it lasts a fall counts 1 block at most as long as it does not drop faster than 0.5 a tick
    (`checkSlowFallDistance`). Before, Space Squid ignored the command and the client's glide never ended.
  - *Riptide* (`src/mineflayer/plugins/riptide.ts`): a trident enchanted with it is not raised out of water and rain
    (`TridentItem.use`, in the right click's prediction). Released after 10 ticks or more in water or rain, it launches
    the player along the look at 1.5 + 0.75 a level above the first (the enchantment's
    `trident_spin_attack_strength`), first moving them 1.2 up when on the ground (with collisions, made by the physics:
    that tick's travel is the air's). It spins them for 20 ticks: the spin pose (0.6 high, eyes at 0.4) while the
    server's living flag 4 or the client's own spin says so (single player's server never sends the player its flags);
    a wall ends the spin; touching a living entity ends it and bounces the player back by −0.2 (the server deals the
    damage). The rain is `Level.isRainingAt`: the client's rain level over 0.2, nothing blocking motion above in the
    column (the weather's heightmap, which also stands for `canSeeSky`), and the biome's precipitation rain
    (`bot.isRainingAt`, `weather.ts`). The launch's sound and the spin's damage are the server's.
  - Tests: `movementPhysics.test.ts` (an item in use: 0.2 straight on, 0.2 × 0.98 × √2 diagonally, a spear at full
    speed; no sprint starts while using, one going on goes on) and `movementWhileUsing.test.ts`. Both fail on the
    former code. Browser check of the dev build on a scratch vanilla 26.1.2 server (the client on 26.1, RCON setting the
    scene):
    - eating a golden apple while walking moved 0.0432 block/tick against 0.2159 free (0.200, steady to 0.0001);
    - seeds held on Use while walking: 1.000;
    - one `START_FALL_FLYING` sent, the server's 0x80 back, the glide kept;
    - a rocket boosted the glide to 1.72 block/tick and stopped with its rocket after 25 to 30 ticks;
    - a landing at −0.15 block/tick: no damage, the glide over;
    - a Riptide III trident out of the rain: not raised;
    - in the rain: raised, launched 15 blocks up (2.25 horizontal and 1.50 vertical after the first tick: the air's
      drag, as vanilla), the spin pose, the server's spin flag.
    The Space Squid glide was checked without a browser (its `START_FALL_FLYING`, landing and fall).
  - Not done:
    - a rocket in single player (Space Squid spawns no rocket);
    - several rockets' boosts adding up (one boost at a time);
    - the first-person trident raise (the renderer); in third person the spin is drawn from the server's flag
      ("Animations and poses"), so not in single player;
    - a spectator touched by the spin (it ends it here);
    - the use durations of the goat horn's instruments (the server's entity event 9 ends that use).
- **The world border and what the player bumps into** (`src-patches/0060-world-border-collisions.patch`, 2026-12-11: the
  client's `src/worldBorder.ts` and `src/mineflayer/entityCollisions.ts`, the physics' `collide`/`noCollision`, the
  renderer's `three/modules/worldBorder.ts`; read in the 26.3 jar: `WorldBorder` and its extents, `ClientLevel.tick`,
  `Hud.extractVignette`, `WorldBorderRenderer`, `Entity.collide`/`collectColliders`/`push`, `CollisionGetter`,
  `EntitySelector.pushableBy`, `LivingEntity.pushEntities`, `AbstractBoat`, `Shulker`, `HappyGhast`, the minecarts'
  behaviours). The client ignored every border packet: it now keeps the border of its level as the game's client does
  (`initialize_world_border` and the five update packets, the one `world_border` packet before 1.17; a new border at
  login and each respawn, the server sending it again), its size moving on the client's own ticks from 1.21.11 (data
  version 4657: not in a frozen world, `/tick step` excepted, at most 20 a second) or in real milliseconds before. It is
  solid: while the player is inside and close to it (`isInsideCloseToBorder`), its shape — everything outside its bounds
  rounded out to whole blocks — is a collider of the move, its step-ups and the free-space tests (sneaking at an edge,
  poses). It is drawn as the game's wall (`forcefield.png` from mc-assets, half of it a block, scrolling every 3 s,
  added in blue when still, green growing, red shrinking, (1 − distance / render distance)⁴ opaque, 0.01 inside the
  border, only within the render distance of a side). Near it the vignette turns red (`Hud.extractVignette`: within the
  warning distance of the border or of where a moving one will be within the warning time) through the player state's
  `borderWarning`, which the vignette draws only when it is on (Options' vignette, as the game's). Entities: the player
  stands on and walks into boats and rafts, a living shulker (its box grown by its lid's peek, eased 0.05 a tick) and an
  adult happy ghast it is above or that stays still, as `Level.getEntityCollisions` gives them to the game's client
  (they also stop a sneaking player at their edge): it fell through them and the server pulled it back. It is pushed as
  the game's client pushes its player — by each living entity whose box overlaps it (away from it, 0.05 at most a tick;
  not by armour stands, bats, parrots, vexes, the ender dragon or a spectator; not while it sleeps, climbs or rides; the
  teams' collision rules) and by a boat it walks into below its bottom —; minecarts push only on the server. Unit tests:
  `worldCollisions.test.ts` (falling onto a boat and sneaking to its edge, the border stopping the player at its rounded
  edge, its lerp in ticks and in ms and its warning, pushes and a team that never collides). Checked 2026-12-11 on a dev
  build against a scratch vanilla 26.1.2 server set over RCON (one guest, SwiftShader, the vignette turned on):
  `/worldborder set 50` (x from −24.5 to 25.5) stops a player walking east at x = 25.7 (the shape at 26) with no
  correction from the server, the wall drawn (0.51 opaque 5 blocks away with 2 chunks of render distance, 1 at it), the
  warning 0.6 two blocks inside and 1 at it with red edges, the wall red and its status shrinking during `/worldborder
  set 40 20s`; in a frozen world (`/tick freeze`) a 10 s shrink holds the border at 60, and it moves on once unfrozen
  (56.4 after 2 s); a player dropped onto a boat stands on it (y = boat + 0.5625, on the ground, no correction); six
  cows standing still against it push it 0.75 block in 3 s. Not done: the camera's entity is always the player
  (spectating another entity keeps the player's border warning), a baby's box is half its kind's (some kinds' babies are
  smaller), and the `scale` attribute does not size other entities' boxes, nor do their metadata (a slime's or magma
  cube's size, a pufferfish's puff, a phantom's size: their kind's base box).
- **Controls** are the game's (`src-patches/0019-controls-options.patch`, `src/vanillaInput.ts` with its tests): the
  mouse turns by Sensitivity's curve, (0.6·s + 0.2)³ · 8 · 0.15° a count (0-200 %, 100 % = 0.15°, the default — the
  client's linear scale turned 1.9 times faster at its default; a value a player had chosen is migrated at the same
  speed, a finger's on a touch screen; a finger, a gamepad's stick and the camera keys keep their speed at 100 %), every
  move counted (the client dropped one under 4 ms after the last: `clientConfig` forces its hidden `preciseMouseInput`
  for releases built without the patch), Invert Mouse X/Y; the hotbar's wheel (read in `controls.ts`, "The game's keys")
  adds up a touchpad's small moves as the game's ScrollWheelHandler does (Scroll Sensitivity 0.01-10, Discrete
  Scrolling; Chrome's `wheelDelta` counts the notches whatever the zoom; a touchpad's pinch, Ctrl without the Control
  key, is no scroll; the wheel turned with Shift held, which Chrome sends sideways outside macOS, is the wheel's still,
  as the game gets it on Windows and Linux); Sneak, Sprint, Attack/Destroy and Use Item/Place Block held or toggled (a
  toggled sneak or sprint kept through screens, a toggled sneak through a respawn and once off the vehicle its press
  dismounted: the control follows it each tick; a touch screen's taps stay held, Toggle is for the mouse and the keys or
  gamepad triggers bound), Sprint Window (forward pressed twice, 0-10 ticks; jump twice to fly: 7 ticks); the sprint key
  read each tick as the game reads it — held, it sprints again at each press of forward, after a wall or a meal; a
  sprint goes on once it is let go; a tap that cannot start one is dropped —; the field of view from the real sprint and
  the movement speed attribute with its modifiers (Speed, Slowness; their names from "The player's movement"), ×1.1
  flying, the walking speed on a vehicle, scaled by FOV Effects, within 0.1-1.5. Options > Controls (FOV Effects:
  Accessibility Settings) shows them as the game's pages do, in the player's language ("The Options screens"; in r5
  the client's own settings screen showed them in English).
- **The game's keys** (`src-patches/0024-game-keys.patch` and its minecraft-renderer change; client-patch.js, play.js):
  F1 (`general.toggleGui`, "Toggle GUI", rebindable) hides the interface and, through the renderer's `hideGui`
  (`inWorldRenderingConfig`), the hand, the block outline (the breaking cracks stay) and living entities' name tags (a
  text display's text and a minecart's or a boat's name stay, as the game's `renderNames()`); a burning player's flames
  stay. The hotbar's keys are commands (`general.hotbar1`-`9`, "Hotbar Slot n", Digit1-9 by default) and the wheel is
  read in controls.ts: both work with the interface hidden (the hotbar's component, which read them, is not there then);
  an open inventory's own number keys and Q (minecraft-inventory reads Digit1-9 and KeyQ) follow the player's bindings.
  Drop: Q one item (player action DROP_ITEM), Ctrl+Q (⌘ on a Mac) the whole stack (DROP_ALL_ITEMS, which Paper and Space
  Squid handle; it dropped one item), the slot emptied at once and the arm swung; held, one more at each key repeat (it
  dropped one per press); `dropStack` (no default key) as Ctrl+Q. F2 takes a screenshot in any screen, and while typing
  in chat: the screen as shown — the world copied in the animation frame after the renderer drew it, the interface drawn
  over it by the browser from a copy of the page in an SVG `<foreignObject>` (each element's computed style, its
  pictures, canvases and fonts inlined as data URLs: this site's files only; what the world's canvas covers in the page,
  by its paint order, hidden; a backdrop filter applied to the world under it; the interface's own WebGL canvases, the
  player in the inventory, keep their last frame to be read) —, named as the game names them (`yyyy-MM-dd_HH.mm.ss.png`,
  `_2`… within a second), downloaded, and the game's `screenshot.success` in chat ("Saved screenshot as …", in the
  client's language table). It saved the world alone, not in a screen, under a name of the browser's locale, silently.
  Checked 2026-12-10 (headless SwiftShader, its browser capped to 4 cores on a loaded host): the inventory's screenshot
  matches the page's own (player model, slots, items, hotbar, the item list), 223 elements, 3.0 s from the key to the
  file of which 0.3 s copying the page and 0.4 s drawing it on the page's thread, the rest PNG encoding and inlining.
  F1, F2 and F11 never reach the browser (its help, its own full screen). F11 and the client's Auto Fullscreen give the
  Orthros page's full screen and its keyboard lock, as the header's ⛶: client-patch.js routes the frame's
  `requestFullscreen`, `exitFullscreen`, `fullscreenElement` and `navigator.keyboard.lock` to play.js's
  `window.orthrosFullscreen`, and play.js passes its `fullscreenchange` to the frame — Chrome locks the keyboard for the
  top page only, so in the frame's own full screen Ctrl+W, Ctrl+T and Esc stayed the browser's. Escape closing a screen
  (the inventory, a chest, chat, a sign) captures the mouse again at once: the client always asks, and the browser
  refuses only when its own Escape freed the mouse out of full screen ("Click to capture mouse" then); escape.js sends
  this page no Escape when the browser frees the mouse (`freedOpensMenu`, docs/game-frame.md: the client opens its pause
  screen itself, and that Escape closed it again). Out of full screen, the first time Ctrl is held in the game on a
  keyboard whose W key types "w" (QWERTY, QWERTZ; an AZERTY's forward key is Z), the page says once that Ctrl+W closes
  the tab: full screen, or a double tap of Walk Forwards to sprint. Checked in a single player world (headless Chromium,
  key presses through CDP): F1 hid the hand and the HUD, 3 and the wheel still changed slot under it; Q sent DROP_ITEM
  (10 → 9), Q held with two repeats three of them (9 → 6), Ctrl+Q DROP_ALL_ITEMS (6 → 0); F2 in the inventory and in the
  chat field saved the screen and said so in chat; Esc out of the inventory captured the mouse again without a click;
  F11 put the Orthros page in full screen (the client's `fullscreenElement` and its own state following) and left it.
  Not checked there: the outline and name tags under F1 (no block aimed at, no other player), the Escape that the
  browser itself keeps out of full screen (it needs real key presses: `tools/check/escape-check.mjs`).
- **The Key Binds screen** (`src-patches/0053-keybinds-screen.patch`: `src/keyMappings.ts` with its tests,
  `src/vanillaKeys.ts`, `src/react/KeybindingsScreen.tsx`, `src/react/parseKeybindingName.ts`; `src/cinematicCamera.ts`,
  `src/spectatorEffects.ts`, `src/narrator.ts`) lists the game's key mappings (Options.keyMappings of 26.1: 26.3's
  client read, its list without the Friends list and Improved Transparency) with the client's commands, as KeyBindsList
  does: by category in KeyMapping.Category's order (Mouvements, Divers, Multijoueur, Gameplay, Inventaire, Mode Créatif,
  Mode Spectateur, Débogage), then by the mapping's order (the debug overlay and modifier first, the charts last), then
  by its name as the player reads it, compared as Java compares strings; names and headings are the game's texts
  (`key.*`, `key.category.minecraft.*`) in the player's language, one key per action. A mapping whose command the client
  has not (most debug keys) shows once a command of the name `keyMappings.ts` gives it exists (the creative hotbars'
  activators did with the creative inventory). The client's own actions follow under "Client web" (zoom,
  camera keys, effects panel; a gamepad's own with a gamepad, voice chat's when there is voice chat), its custom
  commands last. A key is named as the game names it: the character it types on the keyboard's layout, upper-cased (Z,
  Q, &, É on an AZERTY keyboard; `navigator.keyboard.getLayoutMap`, read once, a refusal tolerated: `keybindNames.ts`),
  the game's `key.keyboard.*` / `key.mouse.*` otherwise (Maj. gauche, Clic molette, Bouton 4) — the F3 menu's
  combinations too. A click on a key, then the key or the mouse button to bind (any button, the left one included),
  Escape for none (Non assignée), as KeyBindsScreen — a custom command's key taken out of its list, never saved empty:
  contro-max reads every saved key as a string and one null stopped every key (empty keys an older screen saved are
  dropped at load, `dropEmptyKeys`) —; a key two actions share is `[ key ]` in red on both rows, its tooltip naming the
  others (`controls.keybinds.duplicateKeybinds`), unless both are the game's defaults (F3, the debug keys, F4, the
  middle button); Réinit. per row, Réinitialiser les touches for all (the custom commands kept). The mouse's buttons are
  bindings: Attack/Destroy, Use Item/Place Block and Pick Block on the left, right and middle buttons by default (the
  middle button was wired to pick block); a real press goes through contro-max to the command, which hands mineflayer's
  mouse plugin its press (`controlPress`; the touch controls' and the gamepad cursor's synthetic presses go to the
  plugin as before, never to a binding; a button's release reaches contro-max in the window's capture phase, before a
  screen can stop it — an inventory's slot does, and the first click in game after a container did nothing —, and a
  press whose release was lost is released first); the click that captures the mouse does nothing else, as the game's; a
  key a player had bound to one of the three stays beside its button (migrated once: `orthros.mouseButtons` in the saved
  bindings). The debug keys are bindings too (`debug.modifier`, F3, and the five the client does: reload chunks, chunk
  borders, advanced tooltips, reload resource packs, game mode switcher); a key one of the client's F3 combinations
  takes presses no mapping of `vanillaKeys.ts` with the modifier held, as the game's KeyboardHandler (F3 + F4 switches
  the game mode, not the spectator effect; F3 + G shows the chunk borders, no Quick Actions). The game's mappings it had
  not: Toggle Cinematic Camera (no key: the look eased as MouseHandler eases it, a SmoothDouble per axis fed the frame's
  time times the sensitivity's factor, turning on after the mouse stops), Toggle Spectator Shader Effects (F4: through a
  creeper's eyes green and coarse, through an enderman's inverted, post_effect/creeper and invert's arithmetic as SVG
  filters on the world's canvas, a new camera entity or the first person again turning it back on; the spider's view is
  not done), Highlight Players (held: `vanillaKeyState.spectatorOutlines`, for a glowing outline the renderer has not
  yet), Quick Actions (G: `quickActions.open`, for the server's dialogs the client cannot show yet; nothing until then,
  as the game with no such dialog), and the narrator (Options > Accessibility Settings: Narrator, Narrator Hotkey;
  Ctrl+B, ⌘+B on a Mac, goes to the next setting with the game's toast, not while a text field has the focus; players'
  chat read as "<nom> dit <message>" and system messages, by the setting, with this computer's own voices only —
  `localService`, never a voice that sends the text away —; none in the game's language: Indisponible; the screens'
  narration is not done). The camera packet's handler (`entities.ts`) reads the player's own entity from `bot.entity`:
  it threw where `bot.player` was not there yet, and no camera entity was followed. Checked 2026-12-11 (headless
  Chromium, fr-FR, an AZERTY layout given to the page, a scratch vanilla 26.1.2 server): the view's categories and
  movement rows in the game's French order; Z, Q, A, &, É, Clic gauche, Clic droit, Clic molette, Maj. gauche, Non
  assignée; no conflict between the game's defaults; Attack/Destroy rebound to Z flagged `[ Z ]` on its row and Walk
  Forward's, each tooltip naming the other, stored as `KeyW`; the right button bound to the cinematic camera; Escape
  left Jump unbound with the settings still open, Reset put Space back; in game Z attacked and the left button no more;
  Reset Keys cleared every binding; the left, right and middle buttons attacked, used and picked a block (creative)
  through their bindings; the cinematic camera turned 0 at once, a third in 0.4 s, 97 % in 4 s; spectating a creeper
  turned the world green and coarse, F4 off and on, an enderman's inverted, nothing back in the player; Ctrl+B cycled
  the narrator (no local voice headless: Narrateur désactivé, Indisponible). Not checked in a browser: the click that
  captures the mouse doing nothing else (headless Chromium held the mouse from the join on), a real narrator voice, the
  gamepad column. After the review (same server, fr-FR): a click on an inventory slot left no mouse button held, and
  after E the first left and right clicks attacked and used; a chat macro's key K was kept while its text was typed
  again, Escape took it out (nothing saved empty), a key on its second slot was saved as its only key, and W still
  walked with no page error; F3 + F4 through a creeper's eyes left the effect, F4 alone turned it off; Ctrl+B in the
  chat field left the narrator off, in game it went to Narrates All.
- **The Options screens** are the game's (`src-patches/0074-options-screens.patch`, 2026-12-11:
  `src/react/OptionsScreens.tsx`, `src/vanillaOptions.ts`, `src/react/clickSound.ts`; read in the 26.3 client jar —
  `OptionsScreen`, `OptionsSubScreen`, `OptionsList`, `VideoSettingsScreen`, `AccessibilityOptionsScreen`,
  `SoundOptionsScreen`, `ControlsScreen`, `MouseSettingsScreen`, `ChatOptionsScreen`, `SkinCustomizationScreen`,
  `OnlineOptionsScreen`, `Options`'s value labels, `TitleScreen`): Options... (title screen, pause screen) opens Options
  — FOV and Online... in its 61-pixel header, its pages' buttons two by two in a grid 30 GUI pixels under the header
  (higher when the window is too short for it: `HeaderAndFooterLayout`), Done — in place of the client's tabbed,
  searchable "Settings" panel. Each page is the game's OptionsSubScreen: its title, a list (the game's darker
  background, header and footer separators — their in-world variants in a world —, rows 25 GUI pixels apart, 150-pixel
  widgets two by two or a 310-pixel one, headers, the game's scroll bar; the wheel scrolls half a row a notch), Done;
  Escape is Done. Its widgets are the game's: a stone button "Caption: Value" that goes to the next value on a click
  (Shift: the previous one), a slider whose label is the game's (FOV: Normal / Quake Pro, Brightness: Moody / Default /
  Bright, a volume's OFF, Max Framerate: Unlimited, Chunk Fade: None…; the game's `options.generic_value`,
  `percent_value`, `pixel_value` formats, so "Champ de vision : Normal" in French), a text wider than its widget
  scrolled to and fro as the game's (`renderScrollingString`), the game's tooltip on hover (wrapped at 170 pixels). Only
  the rows whose feature the client has, in the game's order: Video Settings — Display (Max Framerate 10-260 fps by
  tens, 260 Unlimited, without the old slider's lock button; GUI Scale, Fullscreen — the Orthros page's —, Brightness),
  Quality & Performance (Render Distance, Smooth Lighting — the chunks meshed again, as the game's `allChanged`, the
  loaded chunks kept (not F3 + A, which also empties the in-browser single player's loaded columns) —, Clouds Fancy or
  OFF, Particles, Entity Shadows, Menu Background Blur, Weather Effect Radius), Preferences (Show Vignette, Attack
  Indicator, Chunk Fade); Music & Sounds (Master Volume, the ten other sources, Device, Closed Captions, Directional
  Audio, Music Frequency, Music Toast); Controls (Mouse Settings..., Key Binds..., Sneak, Sprint, Attack/Destroy, Use
  Item/Place Block, Auto-Jump, Sprint Window) and Mouse Settings (Sensitivity, Scroll Sensitivity, Discrete Scrolling,
  Invert Mouse X/Y); Chat Settings (the game's seventeen but Save Unsent Chats); Skin Customization; Accessibility
  Settings (Narrator and Controls..., Closed Captions, Menu Background Blur, Text Background Opacity, Chat Text Opacity,
  Line Spacing, Chat Delay, View Bobbing, Distortion Effects, FOV Effects and Darkness Pulsing — their sliders the
  value's square root, as the game's —, Damage Tilt, Hide Sky Flashes, Panorama Scroll Speed, Hide Splash Texts,
  Narrator Hotkey); Online (Allow Server Listings: the client information's `allowsListing`, which the client always
  sent true — now the player's, in the configuration phase's client information and in play's at each change: below,
  "The connection's own packets"). Left
  out, the browser doing it or the client having none: VSync, Reduce fps when, Fullscreen Resolution, Exclusive
  Fullscreen, Graphics API, the graphics Preset, Biome Blend, Chunk Builder, Simulation Distance, Mipmap Levels, Entity
  Distance, Cloud Distance, See-Through Leaves, Improved Transparency, Texture Filtering, Show Autosave Indicator, High
  Contrast, Background for Chat Only, Notification Time, Glint Speed and Strength, Monochrome Logo, Rotate with
  Minecarts, High Contrast Block Outlines, Allow Cursor Changes, the friends list and Realms, Telemetry Data and Credits
  & Attribution; a row whose option another patch adds (Menu Background Blur, Panorama Scroll Speed, Hide Splash Texts,
  Operator Items Tab) shows once that option is there. 26.3's Options has no Difficulty (its World Options screen of the
  pause menu has: "Operator tools"). Resource Packs... opens the game's Resource Packs screen ("Resource packs"),
  Language... opens the game's Language screen ("The interface's language"). Where the game has Telemetry Data...,
  Client Settings... opens the client's own settings (its tabs: touch controls, interface parts, visual effects, data),
  without its VR tab, voice chat, developer rows (packet logging, the All Settings editor, debug switches), storage,
  Remove All Data, the VSync guide (a page of another site), the renderer's logo, detected device, live tuning and
  backend rows; `clientConfig` hides its client mods row (`showModsButton: false`: mods are scripts from other sites).
  GUI Scale is the game's: Auto (0, the default) is the largest scale whose 320 × 240 GUI pixels fit the window, a
  chosen one at most that (`scaleInterface.ts`, in place of the client's table of small-screen scales, which overrode
  the player's choice) — 2 on a 1280 × 720 window, 4 on 1920 × 1080. The title screen has the game's Accessibility
  Settings button (`icon/accessibility`) in 26.x's row of icon buttons, beside the language's globe ("The title screen
  and the menus' backgrounds"). Every button clicks as the game's (`ui.button.click` at 0.25): the stone buttons as
  before, and now the client's flat buttons (server list, settings), its settings' switches, choices, tabs, and every
  slider when it is let go (AbstractSliderButton.onRelease). Checked in a browser (SwiftShader, fr-FR, the dev server,
  2026-12-11): from the title screen, Options and each page opened by a click (Online, Skin Customization, Music &
  Sounds, Video Settings, Controls with Mouse Settings and Key Binds, Chat Settings, Accessibility Settings, Client
  Settings), every text the game's French; Clouds cycled Fancy, OFF, Fancy; GUI Scale Auto → 1 (the interface at 1) → 2
  → Auto; Max Framerate dragged to 100 fps with the click on release, End → Unlimited; GUI Scale Auto 2 on 1280 × 676, 4
  on 1920 × 1036; then on FC2M2 (a guest) the pause screen's Options... opened the game's Options. No outside request,
  no page error. After the review (same day, one browser): the grid's top 91 GUI pixels on a 338-pixel-high window, 87
  on a 240-pixel one; Allow Server Listings OFF sent false in both client informations on FC2M2 (configuration and play
  — play's had stayed true before); Smooth Lighting OFF in game kept the 25 loaded chunks, meshed again and drawn;
  Auto-Jump's tooltip under Auto Parkour in French.
- **The debug screen** (F3) and its keys are 26.1's (`src-patches/0057-f3-debug.patch` and its minecraft-renderer
  change, 2026-12-11; read in the 26.1 client jar, which is not obfuscated: `KeyboardHandler`, `DebugScreenOverlay`,
  `DebugScreenEntries`, `GameModeSwitcherScreen`). The client's `src/debugScreen.ts` (state, keys' actions, packets),
  `debugScreenFormat.ts` (pure: entries, profiles, layout, position lines, SNBT; its vitest test) and
  `debugScreenEntries.ts` (each entry's lines from the game state): the screen is made of the game's debug entries by
  their ids, Always / In Overlay / Never each, the Default profile at first — the version and FPS lines, the server line
  (`"<brand>" server, n tx, n rx`; `Integrated server @ t/50.0 ms` in the browser's single player), memory (the JS
  heap), the system lines (no Java line: CPU threads, the WebGL drawing buffer, vendor, renderer, version), XYZ, Block,
  Chunk with its region file, Facing, the dimension, Section-relative, and the 3D crosshair (the world's axes in place
  of the crosshair, `react/DebugCrosshair3d.tsx`) —, laid out as `DebugScreenOverlay` does (priority lines alternating
  sides, regular lines halved, then groups), the charts and `To edit: press [F3+F6]` lines at the bottom left while it
  is open; the client's own lines (packets, client TPS, backend, renderer, model diagnostics) are gone. F3+F6 is the
  Debug Options screen (`react/DebugOptionsScreen.tsx`: every entry this client has, its three statuses, the two
  profiles; kept in the options `debugProfile` / `debugEntries`, as the game keeps `debug-profile.json`); entries it
  adds there: targeted block (20 blocks, its properties coloured) and fluid with the server's tags (the `tags` packet),
  targeted entity and its tags, light, biome, day, entity counts. F3 toggles the overlay on its release, unless a debug
  key was taken meanwhile: A (chunks reloaded, said), B (hitboxes: the renderer's `three/entityHitbox.ts`, a white box
  from the entity type's size and pose — a player crouching, swimming… —, a red box at its eye height — the 26.1 jar's
  `EntityType` eye heights —, a blue line two blocks along its view, axis-aligned — the entity group's whole rotation
  undone, an item frame's pitch too —, none on an invisible entity; `inWorldRenderingConfig.showHitboxes`), C (`/execute
  in … run tp @s …` to the clipboard), D (the chat cleared, its sent history kept), G (chunk borders: the
  `chunk_borders` entry drives the `showChunkBorders` option, and the renderer settings' Chunk borders row toggles the
  entry as G does), H, I (`/setblock` or `/summon` to the clipboard; with permission level 2 the server's data through
  `query_block_nbt` / `query_entity_nbt`, Shift the client's; SNBT as `CompoundTag.toString`), N (spectator and back to
  the previous mode), P (Pause on Lost Focus, option `pauseOnLostFocus`: off, the page losing focus opens no pause
  menu), T (packs and textures reloaded), V (the version lines the client knows), F4 (the game mode switcher,
  `react/GameModeSwitcher.tsx`, the game's own textures and item icons; each F4 the next mode, F3's release applies it,
  Esc closes it without a change and without a pause), F6, Esc (paused without the menu, "Jeu en pause", where the game
  can pause: single player not opened to the network — Space Squid stopped and the player's physics off,
  `singleplayerPause.ts`, as by the pause menu —, a private world — frozen —; the pause menu elsewhere). The window
  losing focus while F3 is held lets go of it (contro-max releases held keys only when the page is hidden): no key is
  then taken as a debug key without F3. L, S and 1-4 are taken and do nothing (no profiler, texture dump or charts
  here); Q is no debug key in 26.1 (it drops, and F3's release toggles). Each says what it did as the game does
  (`[Debug]:` in bold yellow, the game's text: French with the release's fr_fr). Game modes change with
  `change_gamemode` (1.21.6+; before, and in Space Squid, `/gamemode`), after the game's permission check (entity
  statuses 24-28, op in Space Squid; "Unable to open game mode switcher; no permission" otherwise); the previous mode
  from login, respawn and each change. Reduced debug info (the login flag, entity statuses 22/23, Options > Chat
  Settings: Reduced Debug Info) leaves the entries the game allows (version, FPS, server, memory, system,
  Section-relative) and hides hitboxes and chunk borders; B, C and G then reach the game. The client's own tools (chunks
  debug, widgets, ping, the recipe editor…) are in the F3 long press menu only. Checked 2026-12-11 (headless Chromium
  through the browser slots, a scratch vanilla 26.1.2 server and the browser's single player): F3 held then released,
  combos leaving the overlay as it was; the lines at -10.5 -60 -20.25 (`Block: -11 -60 -21`, `Chunk: -1 -4 -2 [31 30 in
  r.-1.-1.mca]`, `Section-relative: 05 04 11`); G and B with their French feedback; F4 refused without permission, then
  the switcher applying creative as op; N to spectator and back; C and I (the server's `/setblock …
  minecraft:grass_block[snowy=false]`) in the clipboard; the targeted block with 44 tags; D; the gamerule
  `reduced_debug_info` on then off; F6; F3+Esc in multiplayer (the pause menu) and in single player (paused without
  menu: Space Squid's `paused` set and the player's physics off, both back after Esc); `Integrated server @ 0.1/50.0
  ms`; the renderer's Chunk borders row setting the entry (Always, kept across F3) and clearing it (Never); a window
  blur while F3 is held (B then not taken, no toggle at the release, the next F3 tap toggling); Esc on the switcher
  (closed, no pause, the mode kept); a pig, an item frame on the floor and the player's own model in third person drawn
  with their hitboxes (white box, red eye box, blue view line), each box's world rotation zero under a turned or pitched
  group. Not checked: F3+F4 in Space Squid after its fix (its server sends the current mode as the previous one: now
  taken as none), the local player's view line following the camera (fixed after the last run), F3+P and a real focus
  loss (headless).
- **Beds** are the server's, as in the game (`src-patches/0010-bed-sleep.patch`): a click on a bed is the ordinary use
  of a block — the client's own handler called mineflayer's `bot.sleep()`, which by day sent nothing (no spawn point, no
  refusal) and opened a "Cancel" screen that stayed —, so the server sets the spawn point, refuses in the action bar,
  puts the player to sleep or makes the bed explode; that use is the whole click, as in the game, where a bed always
  consumes it (no item in the hand used, nothing tried with the off hand; sneaking with an item in the hand, the item is
  used on the bed instead). While he sleeps (his entity's `sleeping_pos`, as the server says; the wake-up animation, or
  `sleeping_pos` cleared, wakes him) the game's in-bed screen is open whenever no other is (`BedTime.tsx`, as
  `Minecraft.tick`): the chat, where a line sent keeps the screen open, and "Leave Bed" (`multiplayer.stopSleeping`:
  "Quitter le lit" with the game's French text), which, as Esc, asks the server to wake him (`entity_action`
  `stop_sleeping`); it closes when he wakes, the chat staying open with a line being typed. And the game's sleep fade:
  #101020 up to 220/255 over 100 ticks, out in 10 once awake, over the hotbar and under the chat, titles and scoreboard;
  its ticks follow the clock (mineflayer's physics drops the ticks a busy page misses: the screen was still light when
  the server's night ended). In the client's single player (Space Squid) a click on a bed sets the spawn point too and,
  at night, the player sleeps as on a server ("Single player survival" below: the screen, the night skipped after 100
  ticks; it was skipped at the click, without a screen). Checked 2026-12-10 in a browser on a
  scratch Paper 26.3 server (ViaVersion, ViaBackwards, the client on 26.1): by day "Respawn point set" and the refusal
  in the action bar, a bow in the hand not drawn; at night the in-bed screen, a chat line sent with it staying open, the
  fade, the morning closing it; Leave Bed with a line typed (the chat left open with it); Esc. The sleeper lies on the
  bed ("Animations and poses"). Not done: the first-person camera at the bed.
- **Death and game events** as the game shows them (`src-patches/0032-death-and-game-events.patch`: the client's
  `src/react/DeathScreen*.tsx`, `src/gameEvents.ts`, `src/react/WinScreen.tsx`, `src/react/GameEventOverlays.tsx`, a
  mineflayer `game.js` change; 2026-12-11, read in the 26.3 client's `DeathScreen`, `ConfirmScreen`, `WinScreen`,
  `ClientPacketListener`, `ScreenEffectRenderer` and `ElderGuardianParticle`):
  - the death screen opens on the server's death message with its cause (an NBT component since 1.20.3: the client's
    `JSON.parse` of it showed none), else on a health of 0 without one; "Score : N" (the entity data's `score`; Space
    Squid, which has none, its experience points) with N in yellow; the title at twice the size, the cause at y 85, the
    score at y 100, the two 200×20 buttons at height/4 + 72 and + 96, inactive for 20 ticks; vanilla's gradient
    (0x60500000 to 0xA0803030); Esc does nothing; hardcore: "Game over !" and "Devenir spectateur" (the same respawn
    request: the server makes the player a spectator);
  - "Menu principal" asks "Voulez-vous vraiment quitter ?" outside hardcore (Menu principal / Ressusciter, inactive
    for 20 ticks; Esc then answers Ressusciter, as `ConfirmScreen`), and leaves as the pause menu's quit does;
  - an immediate respawn (the `immediate_respawn` game rule: the login's flag, then game event 11, kept by mineflayer as
    `bot.game.enableRespawnScreen`) respawns at once, no screen;
  - game event 0: "Vous n'avez pas de lit ou d'ancre de réapparition chargée, ou le bloc a été obstrué" in the chat;
  - leaving the End the first time (game event 4; from 1.21 the server sends it with 0, only to a player who has not
    seen the credits, and the game shows them whatever the value — before, 1 showed them and 0 respawned at once):
    mineflayer no longer respawns by itself when the client listens (`winGame`, then `bot.respawnAfterWin()`), and the
    win screen scrolls the End Poem (the player's name in it, the obfuscated words of the game's seeded lengths), the
    credits and the closing words over the end portal's shader (`rendertype_end_portal.fsh`, 15 layers, WebGL 2)
    under the credits' vignette, half a pixel a tick; Space ×5, each Ctrl with it +15, the up arrow back, Esc leaves;
    at its end or on leaving the player is put back in the world. Its texts are the game's own files, taken from the
    client jar at install into `app/vanilla-assets/minecraft/texts/` (`lock.json` `vanillaAssets`: `end.txt` and
    `postcredits.txt`, the same in 26.1 and 26.3; `credits.json`, 26.1's or 26.3's, whichever jar the install reads; the
    install requires every file, and a release without one, the client leaves it out);
  - game event 10, the elder guardian's curse: the game's elder guardian model (its layer read from the client jar
    with the other entity models, `elder_guardian` in `entity-models.mjs`) sweeps past the camera over 30 ticks,
    translucent (0.05 + 0.5 sin πf), in a WebGL canvas of its own let go at the end;
  - entity event 35 for the player (a totem): the item that saved it (either hand's with `death_protection`, else a
    totem) swirls in front of the camera over 40 ticks, as `renderItemActivationAnimation` (a flat sprite under the
    page's perspective; hidden with the interface, F1);
  - their sounds and particles are "The player's own sounds"' and "Particles"', the credits' music "Music and the
    sound mixer"'.
  Checked 2026-12-11 in a browser on a scratch vanilla 26.1.2 server (fr-FR): death by a zombie ("… s'est fait tuer par
  un(e) Zombie", "Score : 7" in yellow, buttons inactive then active, Esc ignored, the confirmation and its Esc
  respawning), the immediate respawn without a screen, a totem's activation, the curse, the no-bed line, the win screen
  (poem, 4,736 lines with the credits); the server's win event without a browser, a bot of the patched mineflayer
  entering an end portal in the End: `winGame`, no respawn until `respawnAfterWin`, then back in the overworld.
- **Items**: an item's lore, which the client wrote as raw JSON after the item's name, is under the name in the
  inventory's tooltip, purple and italic as in the game (`src-patches/0002-item-lore-under-name.patch`:
  `getItemLoreLines` fills the tooltip's `lore` lines from the `lore` component, else the NBT's `display.Lore`). Items'
  data components (`src-patches/0005-item-components.patch`): since 1.20.5 an item's enchantments and damage are data
  components, which prismarine-item gave back raw (`enchants` was the component itself), so mining stopped at once with
  an enchanted tool in hand or an enchanted helmet worn (mineflayer's dig time spread it: "is not iterable"), and the
  inventory showed neither a durability bar nor an enchantment. Its dependency patches: prismarine-item reads
  `enchantments` (`stored_enchantments` for a book) as `{ name, lvl }` (and writes them back shown, `showTooltip` /
  `showInTooltip` before 1.21.5) and a `max_damage` over its type's durability; prismarine-registry 1.11.0
  (mineflayer's) keeps the server's enchantment registry from registry_data (1.21+: items name an enchantment by its
  index there, which a datapack's enchantments shift); mineflayer's and prismarine-block's dig times take any other
  shape as no enchantment, prismarine-block applies the player's `block_break_speed` attribute and the submerged mining
  speed in place of the Aqua Affinity test (under its registry name, which the client's protocol data gives it since its
  attribute ids were fixed; "Breaking a block"); minecraft-inventory draws the durability bar as the game (width
  round(13 − damage × 13 / max), colour hsv(remaining / 3, 1, 1)) and the tooltip as the game's: the name in its
  rarity's colour (an enchanted item's raised: common and uncommon to aqua, rare to light purple), in italics when
  renamed, the enchantments grey (curses red) in the game's order (from 1.21 the `tooltip_order` tag's, before it the
  item's own), translated with their level (`enchantment.level.N`, left out when it and the maximum are 1; before 1.13,
  whose language has other keys, the version's English name), "Unbreakable" in blue, nothing when `tooltip_display`
  hides the tooltip (except in creative) or a component (1.20.5 to 1.21.4: the component's own flag, `showTooltip`,
  `showInTooltip` for a book's, Unbreakable's bare false; before 1.20.5 the NBT's `HideFlags`); a damaged item's
  durability and its id only with the advanced tooltips — F3+H (option `advancedItemTooltips`, said in the chat as the
  game does; the chunks debug it opened stays in the F3 menu). The mapper (`src/react/inventory/itemComponents.ts`)
  reads the components the server sent over the item type's defaults: the non-common default rarities and the
  enchantment tags `tooltip_order` and `curse` are the 26.1 server's own (its `--reports` and data pack, server.jar
  SHA-1 3872a7f07a1a595e651aef8b058dfc2bb3772f46), as a table in the code: no file of the game shipped, nothing fetched.
  Checked 2026-12-10 in single player (1.21.4, the dev build in a browser slot): an Efficiency V pickaxe digs stone in
  100 ms (300 without, 7.5 s by hand with an Aqua Affinity helmet), a real dig in survival with both completes, the
  damaged pickaxe's bar is #fff800 at 761/1561, the tooltips as above (a book's curse given last listed first, a book's
  enchantments with `showInTooltip` false and an Unbreakable false left out). Items' looks
  (`src-patches/0038-icon-glint-tints.patch`, 2026-12-11), one implementation for the inventory's icons and the items
  drawn in the world, in minecraft-renderer's patch: the **enchantment glint** (`lib/itemLook.ts` `hasGlint`:
  `ItemStack.hasFoil` — the `enchantment_glint_override` component, else a lodestone compass (`CompassItem.isFoil`) or a
  non-empty `enchantments`; the default-glint items of the 26.1 server's item components report, unless the patch
  removes the override) drawn as the game's glint pipeline (`three/glint.ts`): the same geometry again with
  `enchanted_glint_item.png` (worn armour: `enchanted_glint_armor.png`), its coordinates moved by
  `TextureTransform.setupGlintTexturing` (one texture in x every 27.5 s and in y every 7.5 s at the default Glint Speed
  0.5, turned 10°, scale 8 over item atlas coordinates — a 16-pixel sprite of a 1024-pixel atlas: 0.125 of it per item
  —, 0.16 over an armour texture), its colour times Glint Strength (0.75) added squared (blend SRC_COLOR, ONE) only
  where the item is: on held, dropped and framed items and on each layer of worn armour (one shader for the session, a
  mask per object); in the inventory, the hotbar and the cursor, minecraft-inventory's `ItemCanvas` draws the same
  texture (squared and dimmed once by the client, `src/react/inventory/itemIconLook.ts`) over the icon, masked by it,
  added (`mix-blend-mode: plus-lighter`), turned and scrolling in phase with every other glint. **Per-stack tints**
  (`lib/itemLook.ts` `stackTintColor`, the item model's tint sources: `potion_contents` — its custom colour, else its
  potion's and custom effects' colours weighted by amplifier + 1, as `PotionContents.getColorOptional`, from the 26.1
  registries' potion and mob effect ids and `MobEffects`' colours —, `dyed_color`, `firework_explosion`, `map_color`,
  `custom_model_data`; the NBT before 1.20.5) and armour trims (the paletted permutations the game makes at load:
  `trims/items/*_trim` with `color_palettes/<material>`, from mc-assets' files): `lib/itemIcon.ts` draws the model's
  layers multiplied by their tints — the inventory's icon when the stack's colours are its own (a healing potion red,
  dyed leather, a firework star, a trim), every 3D item with more than one layer or a tint (a held potion is its bottle
  and its colour), worn leather in its `dyed_color` (else the game's undyed #a06540). **Item model properties**
  (`lib/itemModelProperties.ts`, read by mc-assets' item definitions through a patch: a property given as a function of
  the model node reading it): the compass toward the level's spawn (`set_default_spawn_position`'s global position), a
  lodestone or the last death location, spinning elsewhere, its needle wobbling as `CompassAngleState`; the clock from
  the sun's angle in the overworld, spinning elsewhere (`Time`); `charge_type` and `crossbow/pull` (use ticks over 1.25
  s less Quick Charge's 0.25 s a level); `fishing_rod/cast` (the player's bobber); `broken`, `damaged`, `damage`,
  `count`, `has_component`, `trim_material` (the server's `trim_material` registry), `block_state`, `custom_model_data`,
  `local_time`, `main_hand`; `using_item` and `use_duration` by the stack's hand, so the hotbar's bow is drawn while
  drawn, as the game's. The client mirrors what they read each tick (`src/mineflayer/itemModelContext.ts`, into the
  renderer's player state, not tracked). The properties that change while an item is shown (`compass`, `time`,
  `local_time`, `context_dimension`, `using_item`, `use_duration`, `crossbow/pull`, `fishing_rod/cast`:
  `LIVE_ITEM_MODEL_PROPERTIES`) are followed wherever the item is drawn: an icon in the inventory, the hotbar or the
  cursor is drawn again when its model changes (`ItemStack.liveTexture`); the first-person hand resolves its model again
  each tick and changes its mesh without the swap animation (the held item's identity, which plays it, leaves these
  properties out, as `ItemStack.matches` holds); items in frames, on the ground, in display entities and in other
  entities' hands are resolved again each tick and their mesh takes the new model in place (`three/liveItems.ts`). A
  compass another holder has points as `CompassAngleState` does from that holder (`ItemOwner`): from a frame's position
  and visual yaw (its facing and the item's rotation, `ItemFrame.getVisualRotationYInDegrees`), from a dropped item's
  spin, from another entity's yaw, without the local player's wobble; a spinning needle's phase from the holder's entity
  id. Checked 2026-12-11 in a browser on a scratch vanilla 26.1.2 server (items given with components): the glint on the
  enchanted sword and book only, moving (the potion's icon still), in the hotbar and the inventory; the healing potion
  red, the leather cap blue, the firework star purple, the iron chestplate's gold trim; the compass turning with the
  player, the clock from noon to midnight; the held sword's pixels moving with its glint; the armour stand's blue cap;
  then the compass held in first person changing its model as the player turns, with no swap animation (also when the
  server sends its slot again), a framed compass pointing up to a spawn north of its south-facing frame then right when
  the spawn moved east, a framed clock from noon to midnight, the lodestone compass's glint; unit test
  `src/react/inventory/itemIconLook.test.ts` (with the lodestone compass's glint, a held compass's identity whichever
  way it points, a framed compass from its frame). Not done: the glint on elytras and shields, the fog's fade of the
  glint, the trims of a 3D item drawn before the trim palettes loaded (drawn without them until it is drawn again); the
  trims on worn armour are "Held items and worn armour"'.
- **Trading** with a villager or a wandering trader as in the game (`src-patches/0025-villager-trading.patch`,
  2026-12-11; read in the 26.3 client jar's `MerchantScreen`, `MerchantMenu`, `MerchantContainer`, `MerchantResultSlot`,
  `MerchantOffer`, `ClientSideMerchant` and `VillagerData`). The screen showed no offer: the server's trade list was
  read only by mineflayer's `bot.openVillager`, which the client never calls, and the inventory library mounted its list
  for a `villager` window only, never for the `merchant` the server opens. Now `src/react/inventory/merchant.ts` keeps
  the list from the bot's creation on (it comes right after the window, before the screen is up: `trade_list`, before
  1.14 mineflayer's plugin channels) for the open window, and gives it to the library's `VillagerTradeList` through the
  connector's window state (`withMerchantTrades`, wrapped around the connector in `Inventory.tsx`):
  `src/react/inventory/merchantOffers.ts` reads the offers (26.1's costs, item, count and components; an offer sent out
  of stock gets all its uses), prices the first cost as the game (base + max(0, ⌊base × demand × multiplier⌋ in float
  arithmetic) + the reputation's special price, between 1 and a stack), and counts the trades the client makes as the
  game's client does — the server sends the list again only when the trader restocks: each result taken (click,
  shift-click again while the payment lasts and it fits, number key onto an empty slot, Q, Ctrl+Q) adds a use to its
  offer and its experience to the trader's (26.3's `MerchantResultSlot.onTake`). The title is the trader's with its
  level for a villager ("Fermier - Novice", `merchant.title` / `merchant.level.N`), the list's label "Échanges"
  (`merchant.trades`), the out-of-stock cross's tooltip `merchant.deprecated`, all the game's texts. An offer's button
  sends `select_trade` only — the server moves the payment from the inventory into the slots and fills the result, which
  is taken from its slot as any item (mineflayer's `bot.trade`, an automated trade that throws when items are missing,
  is never used) —, with the click sound. Its dependency patches: minecraft-inventory's `VillagerTradeList` is the
  game's screen (seven 88 × 20 buttons at 5, 18 — the game's nine-sliced button sprite, highlighted hovered or focused —
  over a scroll bar at 94 with its scroller and its drag, the wheel anywhere on the screen but the side panels, the
  price with the base count struck through when demand or reputation changed it, the arrow crossed out of stock, the
  cross of the chosen offer out of stock, the experience bar with the part the offer in the slots would add, none for a
  wandering trader or at level 5, the tooltips of the costs and the result by the mouse's place on the button), its
  window the 1.20.2+ `villager.png` with the game's sprites (bundled from mc-assets, as the other screens', a resource
  pack's replacing them) and its result slot at 220 (it was at 216), its background as high as the window (a texture
  twice as wide as high was cut at 138 of 166 pixels); mineflayer's clicks on a merchant window wait for its own trade
  helper only (they threw on every click on the trading slots, the trade unknown). Checked 2026-12-11 in a browser slot
  on a scratch copy of the official 26.1.2 server (a farmer with nine offers, one in demand and discounted, one out of
  stock, and a wandering trader set up by RCON), in French: the title, the label, 7 of 9 offers, "Blé" over the price,
  20 struck and 22; a button: the 64 wheat in the slot, the emerald as result, the bar's light part; a shift-click: two
  trades (2 emeralds, 20 wheat left), the offer out of stock and its cross; the wheel a row a notch; closed, the
  villager levels up: "Fermier - Apprenti", 11 offers, the price back to 25 (the discount ends with the trading); the
  wandering trader's screen without level nor bar; no error, nothing requested outside the site. A unit test (vitest,
  `src/react/inventory/merchantOffers.test.ts`: a 26.1 trade list through the version's serializer and reader, the
  prices, out of stock, a shift-click's trades). The client-side move of the payment before the server's (the game's
  `tryMoveItems`): "The inventory screens' slot rules and timing" below. Not done: trading in the client's single player
  (Space Squid has no villager trading), and the screen's keyboard focus navigation (Tab, arrows).
- **Item tooltips and names** as the game's (`src-patches/0033-item-tooltips-names.patch`, 2026-12-11;
  `src/react/inventory/itemTooltipLines.ts`): an item's name is its custom name (italic), a written book's title, else
  what its type calls it — a potion, splash or lingering potion and a tipped arrow after its potion
  (`item.minecraft.<item>.effect.<potion>`), a shield after its base colour, a player's head after the player, a
  lodestone compass —, its `item_name`, its type's; in its rarity's colour, in the tooltip and above the hotbar. The
  tooltip is the game's lines in the game's order (26.1 `ItemStack.addDetailsToTooltip`): a smithing template's, a disc
  fragment's and a painting's own lines; the instrument, map (id, locked; scale and level with the advanced tooltips),
  bees, container loot, container contents (5 and "and N more…"), banner layers (6), pot sherds, written book (author,
  generation), crossbow projectiles (each kind's own lines indented), fireworks and firework star (shapes, colours named
  after the dyes, fade, trail, twinkle), potion effects (amplifier, duration, colour by category, "When Applied:" and
  the attribute changes), music disc, armour trim (the pattern in the material's colour), enchantments, dye (its colour
  with the advanced tooltips), lore (purple italic under each line's own style); the attribute modifiers per slot group
  ("When in Main Hand:" — an item's base attack plus the player's in dark green, others in their attribute's sentiment
  colour) with its enchantments' attribute effects (Efficiency's mining efficiency…); Intangible, Unbreakable, an
  ominous bottle's Bad Omen, a suspicious stew's effects (creative), a beehive's honey, the can break / can place on
  blocks (a tag's blocks from the server's `tags`); with the advanced tooltips (F3+H) the durability, the item id and
  the "N component(s)" count. The server never sends an item's default components: the tooltip reads the 26.1 game's
  own, generated from the official server Orthros installs for the private worlds
  (`tools/minecraft/item-tooltip-data.mjs`, its data generator's item reports and `DumpItemTooltipData.java` reading its
  registries: defaults shown in tooltips, each item's default component count, the potions' effects, the effects'
  categories and attribute modifiers, the attributes' sentiments, the dyes' firework colours, the renamed language keys)
  as `src/react/inventory/itemTooltipData.ts` in the patch — run it again when the client's game version moves —, and
  the data-driven registries (trim materials and patterns, banner patterns, instruments, songs, paintings, enchantments'
  effects) from the server's `registry_data`, else the version's own. The game's renamed language keys
  (`lang/deprecated.json`: a smithing template is called "Netherite Upgrade", a banner pattern after its pattern, a
  shulker box's contents lines read `item.container.item_count`…) are applied to every language the client loads
  (`src/gameLanguageRenames.ts`, from `src/gameLanguage.ts`). minecraft-inventory draws the lines (`tooltipLines`, §
  codes) in the game's box (#100010 at 94 %, the purple gradient frame, notched corners, a line every 10 pixels, the
  name 2 above the others, no bold, no separators) placed as the game places it (12 pixels right of and above the
  pointer); the recipe guide's items get their type's default tooltip (the item list's, the client's stand-in for the
  creative inventory, keep the name alone: it builds its own stacks); no id line (client-patch.js still hides it for the
  releases before). Not done: a bundle's contents picture and fill bar, the tropical fish bucket's pattern, a spawn
  egg's "Disabled in Peaceful", a dynamic player profile's line; show_item hovers in the chat keep their own lines
  (`TextHoverTooltip.tsx`).
- **Screens the inventory library lacked** (`src-patches/0034-window-types.patch`, 2026-12-11; `src/windowTypes.ts`): a
  mount's inventory, which failed with an English "[client error] … open a pull request on github.com" chat line, opens
  with the game's own menus' shape (HorseInventoryMenu, NautilusInventoryMenu of the 26.1 server jar):
  open_horse_window's count is the chest's columns from 1.21 (1.20.5-1.20.6: the container's size without the body slot,
  before: with it), mineflayer took it for a slot count, so the window is reshaped there — saddle 0, body 1, the chest
  from 2, the player's inventory after (a donkey with a chest: 53 slots, inventory from 17) — and laid out per animal
  and column count, registered at run time (`mount_<slots>_<columns>`): the saddle slot for the `can_equip_saddle`
  animals, the body slot for a horse (a zombie horse from 1.21.11), a llama's carpet (no saddle) and a nautilus' armour,
  their frames, empty-slot icons and the chest grid sprite drawn on the window (`src/react/inventory/WindowLayers.tsx`,
  through a `renderLayer` property the minecraft-inventory patch adds to InventoryWindow and InventoryOverlay), the
  title the animal's name ("Âne"), and its panel the mount itself (`MountModelViewer.tsx`: a copy of the world
  renderer's mesh sharing its geometries and textures, with materials of its own at their colour before the world's
  light — the game draws it at full brightness, the world's are dark at night or under a roof —, lit by the game's
  fixed lights for an entity in a screen (`Lighting` `ENTITY_IN_UI`), 17 GUI pixels a block,
  turned towards the mouse as `renderEntityInInventoryFollowsMouse`, drawn by one renderer for the session: three.js
  hangs a dispose listener of each renderer on the world's shared geometries and textures, so a renderer per opening
  stayed reachable; the library's picture when it has none). The inventory key while riding a horse, donkey, mule,
  llama, camel, nautilus or a chest boat or raft asks the server (`entity_action` `open_inventory`, as the game's
  `isServerControlledInventory`) instead of opening the player's own. The lectern: its window (prismarine-windows patch:
  one slot, no player inventory — closing it used to copy 36 empty slots over the hotbar view; the HUD's hotbar reads
  the player's own inventory meanwhile, minecraft-inventory's connector) opens its book on the server's page (data
  slot 0) in the book screen (`src/react/LecternProvider.tsx`): the arrows ask the server (`container_button_click` 1
  and 2), Take Book (3, only for a player who may build), Done and Esc close the window, the server's close hides it.
  The crafter: its window's ranges (prismarine-windows: inventory 9-44, the result shown at 45, which takes no click)
  and layout as CrafterMenu's; a click on an empty grid slot turns it off with nothing carried, on when off (a number
  key holding something too), `set_slot_state`, the disabled-slot sprite, the redstone indicator and the "Cliquez pour
  désactiver la case" tooltip, the button click pitched as the game's. Each window's data slots are kept from its first
  `container_set_data` (the library's connector, made once the screen shows, missed those sent with the opening). Books
  (`src/bookContent.ts`, `src/react/BookScreen.tsx`, `BookProvider.tsx`): pages read from 1.20.5's components
  (`written_book_content` text components, `writable_book_content`), NBT before — a written book never opened on 26.1, a
  book and quill opened empty and Done then wiped it —; the game's screens: one page of gui/book.png, "Page 1 sur 3"
  (`book.pageIndicator`), the page arrows (Page Up/Down), Done for a written book; Sign and Done for a book and quill
  (1024 characters and 14 lines a page, 100 pages, the trailing empty ones dropped, `edit_book` sent only when changed,
  slot 40 for the off hand; before 1.17.1 as each protocol sends it: 1.13-1.17 the whole item, with the hand up to
  1.16.3 and the slot from 1.16.4, up to 1.12 mineflayer's plugin channel, which the server writes into the main hand's
  book only — an off-hand book and quill opens read-only there; the upstream sign call had the title and author
  swapped); the sign screen's title (15 characters), "par <name>", the warning, Sign and Close and Cancel — all the
  game's texts in the player's language. Unknown windows close with a console line only. Checked 2026-12-11 in a browser
  on a scratch vanilla 26.1.2 server (the dev build, one slot): a chested donkey (E while riding, 53 slots), a
  strength-3 llama, a horse and a camel, E on foot; a lectern's next page and Take Book (the book in the inventory, the
  lectern empty); a crafter's slot off and on again (the block's `disabled_slots`); a book and quill edited, saved and
  reopened; a written book's two pages; the player's inventory unchanged after each screen; after the review's fixes, a
  horse's screen at midnight under a stone roof (its preview in the texture's own colours, about 3.4 times brighter than
  the build before them at night) and three openings drawn on one preview canvas. Unit test `src/windowTypes.test.ts`
  (vitest: the mount window shapes 26.1 to 1.20.4, the crafter's and lectern's ranges). Not done: the nautilus screen
  was not opened in a browser; mount windows of 1.8-1.13 (`EntityHorse` in open_window) keep the library's horse layout;
  a written book's `change_page` click events (its name and author/generation tooltip lines: "Item tooltips and names");
  the lectern and crafter in the client's single player (Space Squid has no logic for them).
- **The hotbar and the slots' overlays** as the game draws them (`src-patches/0039-hotbar-slot-overlays.patch`,
  2026-12-11, read in the 26.3 client jar's code: `Hud`, `GuiGraphicsExtractor`, `ItemCooldowns`, `BundleItem`,
  `BundleContents`, `ClientBundleTooltip`, `BundleMouseActions`, `ClientPacketListener`):
  - **Item cooldowns** (`src/mineflayer/itemCooldowns.ts`): the server's set_cooldown kept by group (1.21.2+: an item's
    `use_cooldown` cooldown group, else its id; an item id before), 0 ticks ending one, none after a respawn (a new
    player); every slot showing the item (hotbar, inventory, carried item, tooltips) covers it in white at alpha 127
    from row floor(16 × (1 − f)) down, over its bar and under its count (minecraft-inventory's `itemCooldown.ts`, read
    by `ItemCanvas`; drawn again only when the rows change). Use Item on an item cooling down sends use_item but starts
    no use, and the off hand's item is tried next (Minecraft.startUseItem's loop over the hands: a pearl cooling down in
    the main hand raises the off hand's shield; it wraps mineflayer-mouse's `startUsingItem` at login, outside the app's
    own wrappers). A cooldown starting for the item being used does not end that use (the game's `handleItemCooldown`
    only records it): the server's end does, without a packet, as `LocalPlayer.onSyncedDataUpdated` — the player's own
    living entity flags in the next entity data, or 4 ticks later what the server last said —, so a goat horn sounds on,
    while a shield an axe disables, a pearl or a wind charge (never used on the server) stop, raised again once the
    cooldown has run if Use is held. Mineflayer's own set_cooldown handler compared an item id the 1.21.2+ packet no
    longer has: it now matches the group, in either hand, ignores a cooldown's end, and ends only `consume()`'s wait,
    not the item's use.
  - **The off hand's frame** only while it holds an item: the game's 29 × 24 sprite one pixel above the strip at −29
    (its item at −26), on the right at 182 (item at 192) for a left main hand (Options > Skin Customization: Main
    Hand); the hotbar attack indicator then moves to the left (w / 2 − 91 − 22).
  - **Bundles** (`src/react/inventory/bundleContents.ts`): their weight in the game's exact fractions (each stack's
    count / its max stack size — a `max_stack_size` of its own counted —, a bundle inside its weight + 1/16, a beehive
    with bees 1; an empty bundle has no component on the wire); the slot's bar 1 + 12 × weight wide (13 at
    most), #7087ff, #ff5454 when full; the tooltip's image after the name (4 cells wide, filled from the bottom right
    leftwards then upwards, the last put in on top, "+N" in the bottom right cell for what `getNumberOfItemsToShow`
    leaves out, the progress bar 94 × weight with the game's sprites — mc-assets' `container/bundle/*`, bundled —,
    "Vide" / "Plein", an empty bundle's description; a fill under 4 pixels drawn with its borders clamped as the game's
    nine-slice), hidden by `tooltip_display`; shown with an item carried too. Only the bundles have these (the game's
    `BundleItem`), not an item given a `bundle_contents` component, whose weight inside a bundle still counts it. From
    1.21.2 the wheel over a bundle in a screen picks the item a right click takes out (one per event, round, with the
    game's wheel: Scroll Sensitivity, Discrete Scrolling, a touchpad's moves added up), told by select_bundle_item, its
    name in a small tooltip above; leaving the slot, a shift-click or a swap (a number key, F) over it sends −1, as the
    game does.
  - **The pickup pop** (`src/react/hotbarPickupPop.ts`): a set_slot of window 0 into slots 36–45 whose stack is new or
    larger (compared before mineflayer applies it, local changes included) squashes the item's icon — not its count or
    bars — 1/g wide and (g + 1)/2 high about (8, 12), g = 1 + f/5 over 5 ticks; an icon drawn after the packet (a
    block's, made on a canvas) pops from when it shows.
  - **The held item's name** (`src/react/HeldItemName.tsx`): shown again only for another item or another hover name —
    not for a durability or other component change —, 2 s (opaque 1.5, fading 0.5), gone at once for an empty hand, in
    its rarity's colour (an enchanted item's raised), in italics when renamed, 14 pixels lower in creative.
  - **Checked** 2026-12-11 against a scratch vanilla 26.1.2 server (offline, flat, items given by RCON) in headless
    Chromium (SwiftShader): the off hand's frame absent while empty, at −29 with a shield and at 182 for a left hand; a
    sword's name shown on selection and gone after 2 s, not shown again for a damage change, shown again renamed and
    enchanted (aqua, italic); the pop of a new dirt stack and of a grown one; an ender pearl thrown with Use held: the
    overlay over its slot, the pearl used once, then the off hand's shield raised, the overlay gone after 1 s; the
    bundle's bar 10/13 at 3/4 in #7087ff, its tooltip's two cells, the wheel's select_bundle_item 0 then 1 with
    "Perle de l'Ender" above, a right click taking the 4 pearls out (the server's set_slot and set_cursor_item), −1
    on leaving the slot; no page error, no request outside the site. Then, after the review: a goat horn with Use held
    still used 1.5 s into its cooldown (no release sent, the server's flags still set) and released at Use's end, the
    pearl with Use held still falling through to the off hand's shield (its one release is mineflayer-mouse ending its
    own "use" of the pearl when the held stack's count changes, as before: the game's client never uses a pearl), a
    bundle with one dirt's progress fill 1 GUI pixel wide, a number key over a bundle with a pick sending −1 before its
    swap. Not done: guests' browser single player (Space Squid) sends no cooldown; the client predicts no cooldown
    before the server's packet (the overlay starts a round trip late); bundles' NBT form before 1.20.5 (such a bundle
    shows as any item) and the older tooltip of 1.17–1.21.1 (the 1.21.2 one is drawn for every version with
    components); the Notification Time accessibility option (the name's 2 s scaled by it). (The carried item after a
    click on a bundle is the server's: set_cursor_item is applied, and the client no longer guesses a bundle's click —
    "The inventory screens' slot rules and timing".)
- **Inventory screens** as the game's (`src-patches/0048-inventory-fidelity.patch`, 2026-12-11; read in the 26.1 client
  jar's `AbstractContainerScreen`, `AbstractContainerMenu`, `CyclingSlotBackground`, `SmithingTemplateItem`), mostly in
  the minecraft-inventory dependency patch:
  - *Clicks that never left.* From 1.20.5 a click's cursor is an item or nothing in the protocol, never
    `{ present: false }`: the library's drags, double clicks and clicks outside the window wrote that, the packet could
    not be written (only an error report), and on FC2M2 and in single player none of them reached the server. They are
    now sent as the game's client sends them (the connector's `predictedClick`): applied first to mineflayer's window
    by prismarine-windows' rules (the game's), with the slots they changed, the cursor they left (prismarine-item
    writes both for the version) and the last stateId received — the library used to raise it at each packet, so the
    server resent the whole window after each, and the screen flickered back.
  - *Drags* (QUICK_CRAFT): a slot is taken only if it takes the item (not a result slot, an inventory armour slot only
    its piece, the enchanting table's lapis slot only lapis), is empty or holds the same item (same components) with
    room, and — but for the middle button — while there are fewer slots than items on the cursor: 3 items over 5 slots
    fill 3. Counts by the game's end of a drag (each slot's limit, the stack size from `max_stack_size`, else the
    type's), shown while dragging in white, yellow when a limit cut them, a single item uncounted. The middle button is
    a creative player's only: with nothing on the cursor the slot's item picked as a full stack, with a stack a drag
    putting a full stack in each slot (QUICK_CRAFT type 2; the game then empties the cursor); in survival it does
    nothing (it was a right click on its release). A drag that took one slot clicks that slot with its button wherever
    it is released (on another slot, outside any), as the game's QUICK_CRAFT over one slot — not the slot under the
    mouse.
  - *F over a slot* swaps it with the off-hand (SWAP, button 40), and the number keys with the hotbar, only with nothing
    on the cursor, Shift or not; the player's own swap-hands key works there too (`controls.ts`' inventory keys). Over
    an inventory slot Shift+F is no longer the item list's favourites filter.
  - *Shift + double click*: every stack of the item last moved with Shift (the game's `lastQuickMoved`) in the clicked
    slot's part of the window (the container, or the inventory — hotbar, armour and off-hand included) quick-moved, in
    slot order, each looked at after the last move. As in the game this needs an item on the cursor; with none, the
    second press is a Shift click on the emptied slot and nothing more moves. A plain double click with nothing on the
    cursor picks the slot's stack up before gathering, as the game's second press. Where the game's menu gathers nothing
    (its `canTakeItemForPickAll`, the registry's `pickAll`: the result of the inventory, crafting, stonecutter,
    cartography and smithing tables, every slot of a villager's) the second click is an ordinary one (one more result
    taken); a furnace's, loom's, anvil's or grindstone's output gathers as any slot. A result slot is a part of its own
    (the game's container), but a furnace's, which is the furnace's.
  - *The cursor the server sets* (set_cursor_item, 1.21.2+), which mineflayer ignored:
    `src/mineflayer/plugins/cursorItem.ts` puts it on the open window (its `selectedItem`) and the screen follows.
  - *Empty slots* show the game's sprites (`gui/sprites/container/slot/`, bundled from mc-assets' — byte for byte the
    26.1 jar's —, a resource pack's when it has them): the armour pieces and the shield, the enchanting table's lapis,
    the brewing stand's bottles and blaze powder, the loom's banner, dye and pattern, a horse's saddle and armour, a
    llama's carpet (its body slot, 1, where a horse's armour goes: slot 0, the saddle, is not a llama's); at the
    smithing table the template slot shows both templates in turn and a template gives the other two slots its lists
    (armour pieces, tools, materials), a new icon every 1.5 s with a 0.2 s cross-fade.
  - *Labels*: "Inventaire" (`container.inventory`) above the player's rows in every container screen but the beacon's,
    "Fabrication" (`container.crafting`) over the inventory screen's grid, from the release's language
    (`gameText`); titles where the game puts them (crafting table, smithing table, cartography table, loom,
    stonecutter). The backdrop is the game's in-world one, a gradient from #101010 at 75 % to 82 %, no blur.
  Checked 2026-12-11 on a scratch vanilla 26.1.2 server (two runs through a browser slot, items given by RCON, the
  server's record read back): F, Shift + double click (all 33 cobblestone of the inventory and hotbar into the chest),
  the left drag (3 planks over 5 slots, one of dirt: 3 filled), the right drag, a right then a left click outside, the
  creative middle drag (3 × 64), an item put on the cursor by `/item … player.cursor`, the silhouettes, the cycling
  smithing icons, the labels; no request outside the site. A third run after the review: a one-plank drag pressed on an
  empty slot and released on dirt, then outside the window, put the plank in the pressed slot each time (nothing
  thrown), and a double click on a furnace's 5 output ingots gathered the inventory's 10 + 7 (22 on the cursor, the
  server agreeing). `src/react/inventory/inventoryClicks.test.ts` writes those packets with the 26.1 protocol (and
  checks that a villager's screen moves nothing on a Shift double click). The off-hand swap in a container, the
  smithing lists by version and the rest: the next bullet.
- **The inventory screens' slot rules and timing** (`src-patches/00NN-inventory-prediction-leftovers.patch`,
  2026-12-11; read in the 26.1 client jar's `AbstractContainerScreen`, `MouseHandler`, `AbstractContainerMenu`, the
  menus' slot classes, `MerchantMenu`, `BundleItem`, `Lighting`, `GuiEntityRenderer`, and the 26.3 server's
  `SmithingTemplateItem`), in the prismarine-windows, minecraft-inventory and minecraft-renderer dependency patches and
  `src/react/inventory/slotRules.ts`:
  - *The slots' own rules* (`Slot.mayPlace`, `mayPickup`, `getMaxStackSize`), which a click's prediction
    (prismarine-windows' `Window.slotRule`, given to each window as it opens) and the screen's drags (the connector's
    `slotRule`, for the stack on the cursor) both follow: a furnace's, blast furnace's or smoker's fuel slot takes fuels
    only (the 26.3 fuel list the recipe book has, a `cooking_fuel` component), a bucket one at a time; a brewing stand's
    bottles its potion inputs (the server's `brewing_input` property set from `declare_recipes`,
    `#brewing_potion_inputs`, else potions and glass bottles), one each, its ingredient slot the server's
    `brewing_reagent` (26.3; a 26.1.2 server sends no brewing sets — its client knows the brewing mixes itself —:
    anything there, the server decides), its fuel slot `brewing_fuel` (blaze powder); a beacon's payment one of
    `#beacon_payment_items`;
    the enchanting table's item slot one item; the loom's banner, dye and pattern; the cartography table's map and
    paper, map or glass pane; the grindstone's damageable or enchanted items; the smithing table's template, base and
    addition (the server's property sets); a shulker box no shulker box; a mount's saddle slot a saddle, its body slot
    what that animal wears (horse armour, a dyed carpet, nautilus armour), one item; a crafter's disabled slots nothing,
    and its result is only shown (`NonInteractiveResultSlot`: never highlighted, nothing put in nor taken, gathered nor
    quick-moved). A click puts in what the slot holds (`safeInsert`: three potions on a bottle slot, one goes in), swaps
    only a stack the slot takes whole, takes from a slot that takes nothing onto the same item; stack sizes from
    `max_stack_size`. The property sets are read from the bot's creation on: the server sends `declare_recipes` right
    after the login packet (`PlayerList.placeNewPlayer`), before the first position and the game's load, and again at a
    `/reload`.
  - *Off-hand swap in a container*: F over a chest's (any container's) slot swaps it with the off-hand at once — the
    window's `offhandWindow` is the inventory's, whose slot 45 the game's SWAP reads —, no longer a round trip later.
  - *When a click is made* (`AbstractContainerScreen.mouseClicked` / `mouseReleased`): with nothing on the cursor at the
    press (the stack lifted as the button goes down; Shift: quick-moved), its release skipped; with a stack, at the
    release (a drag over slots, else that slot) — and outside the window: a press there starts a drag like a slot's,
    its release outside throws the stack (all of it, or one item with the right button), as the game does on release,
    not on the press; another button's release cancels a drag. A *double click* is the same slot pressed again with the
    same button within 250 ms of the screen's last press (`MouseHandler.DOUBLE_CLICK_THRESHOLD_MS`: the browser's
    double click, and the library's 400 ms, are no longer used), gathered on its release (Shift: the stacks last moved
    with Shift). The creative screen's slots and backdrop follow the same.
  - *A bundle's clicks* (`BundleItem.overrideStackedOnOther` / `overrideOtherStackedOnMe`: one put in, one taken out)
    are not predicted any more — the client swapped the stacks, a wrong guess —: the server's slot and cursor
    (set_cursor_item) show them. Only in the client's own windows (prismarine-windows' `clientPrediction`, set by
    `slotRules.ts` on the inventory and each window opened): the single player's Space Squid applies the player's clicks
    with the same library's windows, unmarked, where a bundle's click stays an ordinary one (a swap; it has no bundle
    contents).
  - *Choosing a villager's offer* moves the payment as the game's client does before the server
    (`MerchantMenu.tryMoveItems`, `merchantOffers.ts`): the payment slots emptied into the inventory, then filled from
    it with what the offer asks, up to a stack, and the result shown (`MerchantContainer.updateSellItem`); the server
    moves the same. The wheel over a bundle with items in the trade list's screen picks the bundle's item, not the
    list's row.
  - *Titles and labels at the game's size*: the library drew the containers' titles, the "Inventaire" label, the trading
    screen's and the beacon's labels at 7/10 of the game's font (a font pixel 0.7 GUI pixel); now one font pixel per
    GUI pixel, the text cell's top at the game's y (`vanillaText.ts`), the beacon's "Pouvoir primaire" and "Pouvoir
    secondaire" in #E0E0E0 with the font's shadow. A splash or lingering potion shows its tinted liquid (mc-assets
    replaced their models by an untinted pre-drawn sprite — the brewing stand's grey bottles —: minecraft-renderer's
    `itemIcon.ts` draws the game's two layers, as the firework star's).
  - *The smithing table's icons by version*: the spear and the nautilus armour (1.21.11 on: `SmithingTemplateItem`'s
    netherite upgrade list, the same in 26.1 and 26.3) only for a version that has them.
  - *A mount's preview lit as the game's*: `Lighting` `ENTITY_IN_UI` — two lights fixed to the view, (0.2, −1, 1) and
    (−0.2, −1, 0) in the screen's space —, 0.4 + 0.6 × their cosines, never above 1 (`MountModelViewer.tsx`), where it
    was evenly lit.
  - *The creative screen*: the search's texts (every item's tooltip) made while the page is idle once the screen opens,
    not all at the first letter typed; on a touch screen a long press on a list cell takes a full stack (the
    Shift-click's), no half.
  Checked 2026-12-11 on a scratch vanilla 26.3 server (two browser runs through a browser slot, items and blocks set up
  by RCON, the client's own state read right after each input): F over a chest's torches swapped them with the shield
  at once; 8 cobblestone lifted at the press; dragged over a furnace's input, fuel and an inventory slot: 4 and 4, the
  fuel slot skipped; sticks dragged into the fuel slot (4, one burnt at once: the input was smeltable); a stack held
  over the backdrop at the press, thrown at the release; two clicks 90 ms apart gathered 20 dirt, 320 ms apart did
  not; a bundle carried and clicked on 10 dirt: nothing guessed, then the server's empty slot and the bundle holding the
  dirt;
  a farmer's offer: 10 emeralds in the payment slot and the 6 bread at once, the server agreeing; screenshots of the
  chest's, furnace's, beacon's, horse's (lit) and villager's screens, the brewing stand's potions (the splash potion of
  healing red); no request outside the site. After the review (a third run, same setup): the smithing table's template,
  base and addition slots and the brewing stand's ingredient slot had their rules from the join (dirt refused, the
  template, a diamond sword, a netherite ingot, nether wart taken); 10 dirt dragged over the template slot, then over the
  ingredient slot, and two inventory slots: 5 and 5, the station's slot skipped at once; nether wart clicked into the
  ingredient slot at once, the server agreeing; a bundle's click in the inventory screen still not guessed.
  `inventoryClicks.test.ts`: F in a chest, a furnace's fuel slot refusing a drag, and a bundle clicked on a stack (left
  to the server in a client's window, swapped in a server's). Not done: a bundle's clicks are not predicted (the server's answer shows them a round trip later; the game
  predicts them by its contents' weights); a mount's shift-click with no chest (the game moves between the inventory
  and the hotbar); the long-press menu's texts are the library's English; the mount slots read the items' default
  `equippable` by name (a server's own equippable component is not read); not checked in a browser: 26.1 (private
  worlds), the single player (Space Squid 1.21.4: its bundles are covered by the unit test only), a touch screen, the
  creative search's idle work.
- **The creative inventory** as the game's (`src-patches/0067-creative-inventory.patch`, 2026-12-11; read in the 26.3
  client jar's `CreativeModeInventoryScreen`, `CreativeModeTabs`, `HotbarManager`): in creative, the inventory key opens
  it in place of the survival screen (the game mode changing with either open switches them,
  `CreativeInventoryMount.tsx`), where the client showed the survival inventory and the item list beside it.
  - *Its tabs are the game's own*, built by the game's classes: `tools/minecraft/creative-tabs.mjs` runs
    `DumpCreativeTabs.java` on the official server of each version the client speaks natively — 26.1.2 installed for
    the private worlds, 26.3 downloaded from its pinned address (`lock.json` `client.creativeTabs`, its libraries read
    from the bundle in the builds' cache) —, which loads the vanilla data pack's registries and tags as a dedicated
    server does (`WorldLoader`) and builds `CreativeModeTabs` for an operator with the default features: each tab's row,
    column, background, name key and icon, its items in order with the data components the game gives them (every
    potion, splash and lingering potion and tipped arrow, the enchanted books of each level, the goat horns, the
    placeable paintings and the operators' others, the three fireworks, the 16 lights, the ominous bottles, the
    suspicious stews, the ominous banner, the test blocks), and what each tab gives the search tab (the enchanted books
    of every level). The tables are `src/react/inventory/creativeTabs/tabs-<version>.json` (66-69 KB, 11 KB gzipped),
    each a chunk of its own that the client loads the first time the screen opens (nothing more at the start; nothing
    from Mojang in players' browsers). A version older than the tables (1.21.4, the browser's single player; the older
    ones offered) takes 26.1's, filtered to the items it has, and its search tab ends with the items no tab gives; a
    stack whose data that version cannot hold is left out (its plain item is there). The ids its components name follow
    the server's registries (`registry_data`: enchantments, paintings, goat horns, banner patterns;
    `mineflayer/creativeSlots.ts`), else the vanilla pack's order of the table.
  - *The screen* (`CreativeInventory.tsx`, `creativeScreen.ts`): the 195×136 window with the tab's background
    (`tab_items`, `tab_item_search`, `tab_inventory`), the tabs above and below it with their sprites
    (`tab_top_selected_1`…, `CreativeModeInventoryScreen.getTabX`: the Saved Hotbars, Search, Operator Utilities and
    Survival Inventory tabs aligned right), the unselected ones behind the window and the selected one over it, its
    icon, a tooltip with its name, a pointing hand over the others; the title at (8, 6) in #404040; the scroll bar at
    (175, 18) (`scroller` / `scroller_disabled`), dragged, or the wheel anywhere on the screen, a row per step
    (`ItemPickerMenu.subtractInputFromScroll`); the 9×5 list and the hotbar. The tab last shown opens again (the game's
    static `selectedTab`). The Operator Utilities tab is there for an operator (permission level 2) who turned on
    Options > Controls > Operator Items Tab (`operatorItemsTab`, "Inventaire d'opérateur", off by default as in the
    game). The Survival Inventory tab: armour two by two at (54, 6), the off-hand at (35, 20), the player's model at
    (73, 6), the inventory and hotbar, the destroy slot at (173, 112) ("Poubelle", `inventory.binSlot`), no crafting
    grid. The player's effects beside it as on the survival screen.
  - *The search tab* (`itemGroup.search`, "Rechercher"): its box at (82, 6) has the focus while it is shown (E, Q and
    the digits type into it; Esc closes the screen; a digit over a stack or a hotbar slot still swaps it with the
    hotbar), the chat key on another tab opens it without typing; up to 50 characters. Its items are every shown tab's
    search items, once each, in the tabs' order (the Operator Utilities' only with that tab); the query matches as
    `FullTextSearchTree` does: a substring of one of the stack's tooltip lines in the player's language (its name,
    enchantments, effects and attribute lines: "épée" finds the seven swords, "rapidité" the swiftness potions and
    arrows and the slowness ones — their "-15 % de rapidité" line), or of its id; with a colon, the namespace's and
    path's parts; `#` searches the item tags the server sent, and those tags show in purple in the tooltips of the
    list's stacks. Outside a category tab's list a stack's tooltip names the tabs it is in, in blue
    (`getTooltipFromContainerItem`).
  - *Clicks* as `CreativeModeInventoryScreen.slotClicked`: the stack on the pointer is the client's own (the server
    never knew it; closing the screen loses it, as in the game). On the list: a click takes one (the stack's count),
    Shift or the middle button a full stack, a click with the same item adds one (Shift: fills it), the right button
    removes one, a click with another item (or on an empty cell) empties the pointer; a number key puts a full stack in
    that hotbar slot, F in the off-hand; Q throws one, Ctrl+Q a stack (Q acts only over a slot holding a stack: never
    the destroy slot's). On the hotbar under an item tab and in the Survival Inventory tab: the inventory menu's own
    rules (prismarine-windows' click of the inventory window: pick up, place, swap, Shift's quick move, double click,
    drags, number keys, F), but Shift on the hotbar under an item tab deletes the stack
    (`ItemPickerMenu.quickMoveStack`). The destroy slot empties the pointer; with Shift it empties the whole inventory.
    A click outside the window (not on a tab) throws the pointer's stack, the right button one of it (in the Survival
    Inventory tab the whole stack). Every change of the inventory goes to the server as the game's client sends it —
    `set_creative_slot` with that slot (or -1 for a throw), never a window click (`mineflayer/creativeSlots.ts`): from
    1.21.5 the packet carries an untrusted stack, each component's data its own bytes (prismarine-item wrote the
    component objects there, which the protocol could not write).
  - *On a touch screen* (no E nor Esc, and the screen covers the pause button) a tap beside the window throws the
    pointer's stack, else closes the screen, as the survival screen does there; the search box takes the focus only once
    tapped (its keyboard would cover the screen).
  - *Saved hotbars* (`src/savedHotbars.ts`): C (Save Hotbar Activator) and a hotbar key save the hotbar as that saved
    hotbar, with the game's message ("Barre d'action sauvegardée (restaurez avec X + 1)", `inventory.hotbarSaved`); X
    (Load Hotbar Activator) and the key load it — every slot, an empty one emptied —, in creative with no screen open;
    both keys are in Key Binds' Mode Créatif category. Nine hotbars kept in the browser's storage for every server and
    world (the game's `hotbar.nbt`), with the version they were saved in: a stack with data loads only in that version,
    a plain one in any version that has its item. The entries of the server's data-driven registries a stack names
    (enchantments, a painting's or an animal's variant, a goat horn's instrument, banner and trim patterns, a song,
    those of the stacks it holds: `creativeItems.ts` `registryRefs`) are kept by key, as `hotbar.nbt` names them, and
    found again in the registries of the server where the hotbar is loaded (`registry_data`): each server numbers them
    its own way (another world, data packs). A stack naming an entry that server has not is left out, as `Hotbar.load`
    leaves out a stack it cannot read. The Saved Hotbars tab shows them a row each, an empty one its hint (a paper in
    its key's column: `inventory.hotbarInfo`, not to be taken).
  - *A protocol fix* found on the way (`scripts/holderComponents.mjs`, used by `makeOptimizedMcData.mjs`): from 26.1 the
    game's `instrument`, `jukebox_playable` and `provides_trim_material` components are plain registry holders (the
    26.1.2 and 26.3 jars have no `EitherHolder` left), where minecraft-data's 26.1 to 26.3 kept 1.21.5's either form: a
    goat horn given in creative disconnected the player ("Failed to decode packet set_creative_mode_slot"), and a goat
    horn, a music disc or a trim material with its own component sent by a server was misread. The tooltips read both
    forms.
  - The item list (JEI) is off by default in every mode now ("The interface").
  Checked 2026-12-11 on a scratch vanilla 26.3 server (one creative operator through a browser slot, the server's record
  read back by RCON): the tabs and their order, Building Blocks first with the oak logs, a shift-click taking 64 logs
  into the hotbar, the search ("épée": the seven swords by their French names), a swiftness potion, Sharpness V
  enchanted book, ominous banner, painting (aztec2), suspicious stew (nausea), ominous bottle (2), firework (3) and
  light (level 14) each given with its number key and stored by the server with its components, and a goat horn (the
  first, Ponder: the server keeps no component, its instrument being the item's default) — the player still connected;
  the Operator Utilities tab, the destroy slot (a stack, then Shift: an empty inventory), C+1 then X+1 after a `/clear`
  (the hotbar back on the server), the Saved Hotbars tab; no request outside the site. Again after the review (same
  server, one browser): Q over the destroy slot keeps the pointer's stack; a saved Sharpness V book whose stored id was
  made wrong loads as Sharpness V, from its key; on a touch screen (a `hasTouch` context) the search box waits for a
  tap, a tap on the list then on the hotbar moves one item and leaves the pointer empty, a tap beside then closes the
  screen, and with a stack on the pointer a tap beside throws it (an item in the world), the next one closes.
  `src/react/inventory/creativeItems.test.ts` writes every stack of both tables as a creative slot packet of its version
  (and of 1.21.4) and reads it back, checks a goat horn's bytes, and that a saved stack's registry entries come back by
  key under another server's ids. Not done: the 26.1 path (private worlds) and the browser's single player (1.21.4,
  Space Squid) were not run in a browser (the unit test covers their packets); a server's experimental features add no
  items to the tabs (the tables are the default features'); the `#` search's tags are the server's item tags only, by
  their id (not the block tags the game also searches).
- **The recipe book** (`src-patches/0070-recipe-book.patch`, 2026-12-11; read in the 26.3 client jar with javap:
  `RecipeBookComponent` and its crafting and furnace kinds, `RecipeBookPage`, `RecipeButton`, `RecipeBookTabButton`,
  `OverlayRecipeComponent`, `GhostSlots`, `ClientRecipeBook`, `RecipeToast`, `PlaceRecipeHelper`, `SlotDisplay`) on the
  inventory, crafting table, furnace, blast furnace and smoker screens, protocols 1.21.2 and later (26.3, 26.1, 1.21.4;
  older versions show no book). `src/core/recipeBook.ts` keeps what the server sends — `recipe_book_add` (each recipe's
  display, group, category and needed ingredients; replace, highlight, notification), `recipe_book_remove`,
  `recipe_book_settings` (each book open, filtering), `craft_recipe_response` (the ghost recipe) — and sends
  `craft_recipe_request`, `recipe_book` and `displayed_recipe`; `src/core/recipeBookLogic.ts` is the game's logic: the
  recipes in the order of the game's `HashMap` (the book's order; a new one, 16 buckets, at each login as the game makes
  a new `ClientRecipeBook`), grouped in collections, SlotDisplays resolved (item tags from the server's `tags`, kept by
  `blockPredicate.ts`; any_fuel: the 26.3 items with `cooking_fuel`), the player's 36 ordinary stacks and the grid
  matched to each recipe's ingredients (`StackedItemContents#canCraft`), `PlaceRecipeHelper`'s placement.
  `src/react/inventory/RecipeBook.tsx` draws it in the game's pixels with its sprites (bundled from mc-assets), without
  changing the inventory library: the green button on the window (the inventory's at 104, 61, the crafting table's at 5,
  34, the furnaces' at 20, 34), the book (147 × 166) at the window's left, the window 77 pixels to the right (a class on
  the overlay, `RecipeBook.css`; on a screen narrower than 379 pixels the book alone, centred, Esc closing it — also
  from the search box —); tabs (search — a compass —, then each category with a recipe this screen shows, bouncing when
  they hold new recipes as the book opens or the recipes change), the search box ("Rechercher..."; the result items'
  names in the player's language; `namespace:path` keeps the collections with that namespace whose ids' paths or names
  hold the path, as `FullTextSearchTree#searchResourceLocation`; the chat key focuses it, and while it has the focus the
  game's keys are text), the filter button ("Fabrications réalisables" / "Toutes les recettes", and the furnaces' own),
  pages of 20 with "1/4" and arrows, each collection a button — green when one of its recipes can be made, a pile when
  it has several of one look, its results in turn every 1.5 s (Ctrl held stops them), a new recipe bouncing once and
  then seen —, its tooltip with "Clic droit pour plus", the right click's pop-up of its recipes (the makeable ones
  first, blue; while it is open any press is its own: beside it the press only closes it, its release never reaching a
  slot). A click places the recipe (the server moves the items; Shift: as many as can be made; Enter or Space places the
  last one again), a recipe the player cannot make comes back as a ghost recipe in the grid (red square, the item under
  a white veil, the result's count; a furnace's fuel cycling through the fuels in an empty fuel slot), with its tooltip
  while the book is shown, until a crafting slot is clicked. New recipes with the notification flag bring the recipe
  toast (`src/react/RecipeToast.tsx`: "Nouvelle(s) recette(s) !" / "Voir le livre de recettes", each recipe's result
  with its station small at the corner, in turn over 5 s); the toasts are now drawn over the inventory screen, as the
  game draws them after the screen. Checked 2026-12-11 on a scratch Paper 26.3 (FC2M2's own install, a flat world, items
  and recipes given by RCON; two runs through a browser slot): the toast at the logs' pick-up, the button, the 77-pixel
  shift and the book 149 pixels left of the window, the craftable filter (only the planks), a click filling the 2 × 2
  grid with a log (4 planks in the result), a ghost crafting table with its cycling planks and their tooltip, the
  13-recipe planks pop-up (oak's blue), Shift on the crafting table's planks (all 5 logs placed), the furnace's book (20
  recipes, 1/4) and its ghost (potato, fuels, baked potato); no request outside the site. After the review's fixes, a
  third run on a scratch vanilla 26.1.2 (the private worlds' server, client version 26.1: 20 recipes on the first page,
  the 12-recipe planks pop-up): a press on a 10-cobblestone slot closing the pop-up moved nothing (the next clicks
  picked the stack up and put it back), the ghost crafting table's tooltip ("Planches carmin") shown with the book open
  and gone with the book hidden (the ghost kept), and on a 360-pixel-wide screen (GUI scale 1) the book alone, Esc with
  the search box focused closing the book only, a second Esc the screen. `src/core/recipeBookLogic.test.ts`: the
  ingredient matching, the placement in a larger grid, the book's order. Not done: Space Squid (the browser's single
  player) sends no recipes (its book stays empty, as the game's with such a server); smithing trims, potions and dyes in
  recipe displays are drawn as their base items; the book's keyboard focus navigation (Tab, arrows) and narration.
- **Stations** (`src-patches/0047-stations-enchant-anvil-brewing.patch`, 2026-12-11): the enchanting table, the anvil
  and the brewing stand drawn and used as the game's screens (`EnchantmentScreen`, `AnvilScreen`, `BrewingStandScreen`
  of the 26.3 client jar, the menus of the 26.1.2 server's, read with javap), in minecraft-inventory's patch
  (`EnchantmentOptions.tsx`, `EnchantingBook.tsx`, `AnvilInput.tsx`, `AnvilCost.tsx`, `registry/inventories.ts`, the
  connector) and `src/react/inventory/containerScreens.tsx`. The connector gives the screens the player's level and
  creative's infinite materials (updated on `experience` and `game`), and starts from the window's data the server sent
  as it opened (`win.containerData`, kept from `open_window` on by `recordContainerData`: a brewing stand's fuel and an
  enchanting table's seed are sent once, before a screen's connector exists — the fuel bar was empty on opening); a
  client-side anvil cost never overrides the server's. **Enchanting table**: each row with a cost shows the game's
  galactic words — `EnchantmentNames`' 62 words drawn with the game's random generator (java.util.Random's LCG) from the
  menu's seed, in the galactic font (`minecraft:alt` of `vanilla-assets/`, through the provider's `renderFontText`;
  `headByWidth` cuts them to 86 pixels less the cost's width) —, the cost at its lower right, dimmed when the player
  lacks the row's lapis lazuli (1 to 3) or levels, never in creative, and only then refused; the tooltip is the game's
  (`container.enchant.clue` with the enchantment's full name from the server's registry, grey — red for a curse —, then
  outside creative an empty line and the level required in red, or the lapis lazuli, red when short, and the levels);
  the book is the game's model (`BookModel`: covers, spine, pages, two turning pages; `GuiBookModelRenderer`'s pose and
  `ENTITY_IN_UI` lighting) projected on a canvas at (14, 14), 24 × 17, opening while a row is offered and turning its
  pages when the item changes (`tickBook`, interpolated between ticks). **Anvil**: the name field shows the first slot's
  item's name whenever that item changes, keeps the focus (typing E or a digit never closes the screen nor swaps a
  slot), 50 characters, § and control characters left out; the name goes to the server as the game sends it — empty
  while it is the item's own name on an item without a given name, only when it changed — so a repaired named sword
  keeps its name and an unchanged one costs nothing; mineflayer's anvil helpers exist only for `bot.openAnvil`, so a
  player's anvil never sent a name before (the connector now knows the window by its type); "Too Expensive!" in red from
  40 levels outside creative, the cost in red when the player has fewer levels, on the game's dark box, the red cross
  when an input has no result; the texts the game's (`container.repair.cost`, `container.repair.expensive`: "Coût : %s",
  "Trop cher !"). **Brewing stand**: the arrow and the rising bubbles only while a brew runs (`(int) (28 × (1 − left /
  total))`, bubbles `[29, 24, 20, 16, 11, 6, 0][left / 2 % 7]`), the fuel bar at (60, 44) rounded up (26.2+'s totals
  used when sent, else 400 and 20). Checked 2026-12-11 in a browser (`tools/with-browser-slot.sh`, the dev build) on a
  scratch official 26.1.2 server: rows gated at levels 1 and 30, the words those of Java's generator for the seed, the
  tooltips in French, creative, an enchantment taken; "Excalibur" pre-filled and focused, sent, kept on the repair
  ("Coût : 1"), "Durandale 2" typed, "Trop cher !" with the cross; the brew's arrow and bubbles, none after it, the fuel
  bar on reopening (24/24). Not done: the anvil's name in the client's single player (Space Squid has no `name_item`).
- **Stonecutter, loom, smithing and cartography tables** (`src-patches/0069-stations-recipe-lists.patch`, 2026-12-11):
  their own parts as the game's screens draw and use them (`StonecutterScreen`, `LoomScreen`, `SmithingScreen`,
  `CartographyTableScreen` and their menus in the 26.3 client jar, read with javap), drawn under the window's slots
  (`src/react/inventory/StationLayers.tsx`, through `WindowLayers.tsx`'s `renderLayer`) from lists made as the game's
  client makes them (`src/react/inventory/stationLists.ts`). A button sends its index as the game does
  (`container_button_click`, the select sound `ui.stonecutter.select_recipe` / `ui.loom.select_pattern` at the
  interface's volume 0.25, `SimpleSoundInstance.forUI`), the choice shown at once and then the server's data slot
  (`windowData`); the wheel scrolls a list anywhere on the screen but over a bundle with items, whose slot takes it
  first (`AbstractContainerScreen.mouseScrolled`, `BundleMouseActions`). **Stonecutter**: the server's selectable
  recipes (`declare_recipes`, kept from the join: since 1.21.2 each an input set — ids or an item tag, the server's tags
  — and the stack it shows), those that take the input item in the server's order (`selectByInput`); before 1.21.2 every
  stonecutting recipe, those the item matches sorted by their result's description id (`getRecipesFor`); four by three
  buttons (16 × 18 at 52, 14), the result's tooltip, the scroller (wheel anywhere, drag) disabled up to 12, the list
  back to its top at each change of the input slot, no recipe chosen as soon as another item is put in (as the client's
  `StonecutterMenu.slotsChanged`, not waiting for the server's -1), the recipe already chosen not sent again. **Loom**
  (1.19+): the patterns of a tag in its order — `#no_item_required` without a pattern item, else the item's
  `provides_banner_patterns` (its default `pattern_item/<name>`) — by the `banner_pattern` registry's ids (the server's
  `registry_data`, the item tooltips' `registryEntries`; the game's own order before 1.20.5), shown for a banner and a
  dye; four by four buttons (14 × 14 at 60, 13), each a grey 5 × 10 banner with the pattern's texture
  (`textures/entity/banner`, the release's), its name in the dye on hover (`block.minecraft.banner.<pattern>.<dye>`),
  the scroller past 16; the banner the result will be at (141, 8), its base colour and layers tinted as the world's
  banners (`bannerRenderer.ts` `renderBanner`); the error mark around the result on a banner of six layers. The result
  slot is at (143, 57), the middle of its frame (minecraft-inventory's registry had 58). **Smithing table** (1.20+): the
  error mark at (65, 46) from the server's data slot (1.21.2+; three inputs and no result before), its tooltip, and the
  hints over the empty template slot and, with a template, the base and addition slots (`container.upgrade.*`,
  `item.minecraft.smithing_template.*`, cut at 115 pixels). Its window was one slot short in prismarine-windows (the
  1.16 layout: player inventory from 3): with a smithing table open the client saw the inventory one slot off, and on
  closing it copied it shifted — every stack one slot further, the last hotbar slot's lost until the server resent it;
  from 1.20 its inventory starts at 4 (patches/prismarine-windows.patch). **Cartography table**: the map frame, the map
  as a frame shows it (`maps.ts` `framedMapImage`, upright) at 0.45, with paper the scaled frame at 0.226, with an empty
  map two duplicated frames at 0.34, with a glass pane the lock; the error mark for a locked map with paper or glass, or
  paper on a map that cannot grow (`#extendable_maps`, scale 4); none while the client has no data for the map (its
  scale and lock: the item tooltips' `mapState`). The server's tags in order: `debugScreen.ts` `tagEntries`. Checked
  2026-12-11 on a scratch Paper 26.3 (`tools/minecraft/dev.sh`, the dev build), in a browser (26/26): the stonecutter's
  11 recipes for stone in the server's order, "Escalier en roche" on hover, a click giving stone stairs then chiseled
  stone bricks, then cobblestone put in with the server's data slots held back — no recipe chosen, its first one chosen
  by a click; the loom's 16 first patterns, "Champagne de gueules" on hover, the red stripe made and previewed, the
  wheel scrolling the list but not over a bundle, the creeper pattern item alone and chosen; the smithing table's hints
  and error mark with its tooltip, then the netherite sword; the cartography table's map, scaled with paper, locked with
  a glass pane; the select sounds at 0.25; no request outside the site. Without a browser, the client's own mineflayer
  and libraries as a bot and the lists of `stationLists.ts` from what the server sent: each of the 11 stonecutter
  buttons, four loom patterns (red stripe, gradient, square, border), the creeper pattern item, the smithing error slot
  and the netherite upgrade, the inventory unshifted after the smithing table, a map scaled and locked (14/14);
  `stationLists.test.ts` reads 26.3 and 1.20.4 `declare_recipes` off the wire. Not done: the smithing table's armour
  stand preview; the loom before 1.19 (patterns by their own ids); single player (Space Squid has none of these
  stations).
- **Text components** are read and drawn as the game does (`src-patches/0016-text-components.patch`, 2026-12-10), by the
  one reader the chat, titles, action bar, tab list, scoreboard, boss bars, books, death screen and container titles
  share (`src/chatUtils.ts` `formatMessage`): each component's style inherited from its parent key by key (a join
  message's name stays yellow), translations in the player's language with vanilla's template rules (`%n$s`, `%%`, the
  raw template when one is unsupported) and `fallback`, `keybind` named after the player's own key
  (`src/keybindNames.ts`), 1.21.5+'s `click_event` / `hover_event` (and the older forms), `insertion`, `shadow_color`,
  legacy § codes over the run's style (§r back to it, as 26.1's StringDecomposer), and the chat type's decoration (a
  whisper grey and italic: prismarine-registry and prismarine-chat patches, which also keep the type's translation key
  for the player's language). Drawn (`src/react/MessageFormatted.tsx`, `textGlyphs.tsx`, `TextHoverTooltip.tsx`): the
  named colours as their sRGB values with vanilla's quarter-colour shadow, bold as a second copy one pixel right,
  obfuscated text cycling random glyphs of the same width, hover tooltips in vanilla's box at the pointer (show_text;
  show_item's name in its rarity's colour, enchantments, lore — its own tooltip beside the inventory's; show_entity not
  shown, as in the game without advanced tooltips; gone when the chat closes), `run_command` sent as the player's
  version does it (1.21.6+: a signed command — msg, me, say… — offered for the chat instead, vanilla's commands that
  need a permission level asked first; 1.19.1–1.21.5: only a value with its `/`, a signed command refused; before: the
  value as if typed in the chat), `open_url` (http/https only) after vanilla's link confirmation, shift-click inserting
  an `insertion`; those screens' texts in the player's language, vanilla's en_us for a key its version lacks. The reader
  stops at 32 Ki characters or 65 536 components (an argument repeated at every level would double the work at each).
  The bitmap fonts a component can name (`minecraft:alt`, the enchanting table's galactic alphabet;
  `minecraft:illageralt`) are drawn from the game's own font files, which `install-engine.mjs` takes from the official
  client jar of 26.1 (`lock.json` `vanillaAssets`: the jar's SHA-1, each file's SHA-256 — or the list of the jars' own
  for a file that differs between them; `--client-jar` for another jar with the same files: `build.sh` gives the one its
  worldgen step cached) into `app/vanilla-assets/` (`vanilla-assets.mjs`), served by Orthros only; `dev.sh serve` puts
  them in its dev release from that cached jar too, else copies the live release's (without either, that text is drawn
  in the default font). Container titles keep their colours (minecraft-inventory patch: `§#rrggbb`, the title's #404040
  for its uncoloured runs, no shadow), and getting on a mount shows vanilla's hint in the action bar (`mount.onboard`
  with the sneak key). Not done: obfuscated text on signs (their bold: "Signs and banners"), resource packs' lang and
  font files. Team names with their prefix and suffix: "The tab list and the scoreboards", and name tags in "Entity
  details".
- **The chat, titles and action bar** as 26.1's client shows them (`src-patches/0054-chat-display-titles.patch`,
  2026-12-11; checked against the 26.1 and 26.3 client jars' `ChatComponent`, `ChatListener`, `GuiMessageTag`,
  `ChatAbilities`, `Gui`/`Hud`; `src/chatDisplay.ts`, `Chat.tsx`, `ChatProvider.tsx`, `Title.tsx`, `TitleProvider.tsx`):
  - a closed chat's line stays 9 s from when it came, then fades over 1 s with the game's alpha, (1 − t)² (a CSS curve
    that gives it exactly, timed from the line's own time, not from its mount); 9 px lines (Line Spacing adds to them),
    90 px closed (Unfocused Height), 180 px open (Focused Height), 100 messages kept, runs of spaces and line breaks
    kept;
  - each line's source and trust tag: the grey bar (#D0D0D0, 2 px) at its left with the game's text on hover — a
    player's unsigned message "Unverified message. Cannot be reported." (every player message on FC2M2, the player's
    own included, as the game on a server that cannot sign; none for the player's own in single player or a private
    world — Space Squid sends it back as a server message, `<name> text`: the client files that one as the player's
    own), a disguised one "Server message. Cannot be reported.", the server's and the client's own "Server message.";
    and the game's notice on joining a server that does not enforce secure chat ("Chat messages can't be verified",
    once a connection, not in the player's own worlds);
  - the game's Chat Settings in Options > Chat Settings, in its order and with its texts' keys: Chat (Shown /
    Commands Only / Hidden: in the client information, so the server sends no player chat; the client also drops what
    the setting hides — Space Squid ignores it — and keeps the player's lines it hides from being sent, with the game's
    red notices), Colors (§ codes dropped from chat lines, `formatMessage`'s `stripLegacyCodes`), Web Links and Prompt
    on Links (`open_url`), Chat Text Opacity (the text's alpha 10–100 %), Text Background Opacity, Chat Text Size, Line
    Spacing, Chat Delay (players' messages queued, one every so many seconds, the game's "[+N pending lines]" under the
    chat, a click shows the next; the game's text is the whole slider, `options.chat.delay` "Chat Delay: %s second(s)"
    and `options.chat.delay_none`: the row's label is its part before the value, the value the rest), Width, Focused and
    Unfocused Height, Command Suggestions, Only Show Secure Chat;
  - a signed message the server deletes (`hide_message`, by its signature) becomes the game's grey italic deleted
    marker, never before it has been 3 s on screen (FC2M2 signs nothing: never seen there);
  - titles: 10/70/20 ticks by default, changed only by the server's times (a negative one kept) or a reset, a title on
    screen starting again; shown for fade-in + stay + fade-out from its title packet, linear fades, 0 is none; a
    subtitle waits for a title and goes with it; clearing the titles leaves the action bar. The action bar (its packet,
    an overlay system message, the mount hint) is its own: 3 s from each message, full at once, its last second fading;
    `bot.emit('actionBar', component, true)` cycles its colour as the game's "Now Playing" (`Mth.hsvToArgb`, the text
    without a colour of its own taking it). Sizes and places in GUI pixels as the game's: the title 4× the text above
    the centre, the subtitle 2× below it, the action bar at the text's size 72 above the bottom;
  - elsewhere: the narrator (its module, Ctrl+B and the Chat Settings row: "The Key Binds screen"), Hide Matched Names
    ("Social Interactions"), the tab list's header and footer ("The tab list and the scoreboards"), "Now Playing" itself
    (the jukebox's level event: "Level events, jukeboxes and explosions"); not done: Save Unsent Chats; the restricted
    chat's notice opens Options rather than the game's restrictions screen, and a line the setting refuses is told in
    the chat (the game keeps its screen open and shows it under the input).
- **The chat's command line** is the game's (`src-patches/0055-chat-completion.patch`, 2026-12-11; read in the 26.1
  client jar's CommandSuggestions, SuggestionsList, ClientSuggestionProvider and ChatScreen, and Brigadier 1.3.10). The
  server's command tree (`declare_commands`) is parsed on the client as the game's CommandDispatcher parses it
  (`src/react/commandTree.ts`, with its vitest tests): literals, redirects (`tp` → `teleport`, `execute … run`),
  Brigadier's types exact (bool, integer, long, float, double with their bounds, the three string modes), the game's
  read as the game reads them where the line shows it (coordinates with `~` `^`, entity selectors and their options,
  identifiers, block states and their properties, items checked against the version's data, ranges, time, colours,
  enums), the others leniently (an SNBT value, a word). Under the input, as the game draws it
  (`src/react/CommandSuggestions.tsx`, `commandSuggestionsController.ts`): the suggestions list (ten lines, the
  selection yellow, dotted where more are hidden, the selection's tooltip under the pointer — the selectors' in the
  player's language), else the grey usage of the node under the cursor (`<targets> <item> [<count>]`) or why the line
  cannot be read (`Entier attendu à la position 17 : ...p diamond <--[HERE]`: Brigadier writes `<--[HERE]` itself, the
  server's own error after Enter says `<-- [ICI]`); over the input the command's colours (literals grey, arguments aqua,
  yellow, green, light purple, gold in turn, the unread rest red) and the rest of the selected suggestion in dark grey
  after the cursor. Keys: the list shows itself once the line is edited (`autoRequestCompletions`, the game's Command
  Suggestions option), Tab fills in the selection then cycles (Shift+Tab back), Up and Down move in the list (the
  history when it is hidden), Esc hides it (Esc again closes the chat), a click fills in, the wheel scrolls; a line from
  the history shows no list until edited, as the game. Suggestions are made where the game's client makes them —
  literals, booleans, coordinates (the block or point under the crosshair, else `~ ~ ~`), selectors (only from
  permission level 2, the entity events 24–28) and the online names, the version's registries (items, blocks, entity
  types, effects, enchantments, particles, biomes, attributes, sounds), dimensions from the login packet, teams — and
  the server is asked for the rest (`minecraft:ask_server` and the other providers, unknown registries, item components,
  NBT): `tab_complete` with the client's own transaction id, only its answer taken, a new request replacing the last.
  Filtering and order as the game's (`matchesSubStr`: the start of the text or of a part after `.` `_` `/`; ids by path
  in `minecraft:`; those starting with the typed word first). In plain chat, Tab completes the online players' names and
  the server's chat completions (`chat_suggestions`: add, remove, set); the `@` pings only behind their option. A server
  without a command tree (Space Squid, before 1.13) keeps its own answers for the word at the cursor in the same list
  (asked on each edit, or by Tab when the Command Suggestions option is off). A node's suggestion provider is read where
  node-minecraft-protocol decodes it (`extraNodeData.suggestionType`): the plugins' commands (Bukkit's `args`) and the
  game's custom ones (`/function`, bossbar ids, `/tag … remove`) ask the server. Brigadier's parser code is ported under
  its MIT licence (NOTICE.md). The client's `/pos` and `/mesherlog` are single player only: on a server every command is
  the server's. Not done: `hide_message` (FC2M2 never sends it), the Command Suggestions switch in the chat settings,
  entity tags and block/item tags in local suggestions (the server's answer is not asked for them), block entities' `{`
  after a block id.
- **The tab list and the scoreboards** as the game's (`src-patches/0056-tab-list-scoreboard.patch`, 2026-12-11; checked
  against the 26.3 client's `PlayerTabOverlay`, `Hud` and `ClientPacketListener`, the classes read with `javap`). The
  list (Tab): the players the server lists (`update_listed`), 80 at most, in the game's order (list order high first,
  spectators last, team name, name ignoring case), in columns of 20 rows at most; each one's tab list name when the
  server sent one, else the team's prefix, name and suffix in the team's colour (`PlayerTeam.formatNameForTeam`),
  spectators in italics at 0x90 alpha; the ping as the game's five bars (`icon/ping_*` sprites of the bundled textures:
  5 under 150 ms, unknown below 0); the `list` objective's score in its number format (yellow by default, none for a
  player without a score) or hearts (`hud/heart/*`, blinking after a change, "N hp" when they would not fit); faces only
  where the game draws them (single player or a private world, an online-mode server); the header and footer in the
  game's font, wrapped at the screen less 50 pixels; the game's 50 % black box and faint rows, sizes in GUI pixels. In
  single player or a private world it shows only with another listed player or a list objective. The sidebar: the
  objective of the player's team colour (`sidebar.team.<colour>`) before `sidebar`, its title as its whole component, at
  most 15 rows (holders starting with `#` hidden) by score then name ignoring case, each row's display name (1.20.3+) or
  holder formatted for its team, the score in its own number format, else the objective's (blank, styled, fixed), else
  red; no text shadow, the game's 40 %/30 % backgrounds and place (1 pixel from the right, a third of the rows below the
  middle). A display slot set to no objective (or one the client lacks) is emptied, and so is every slot of a removed
  objective (mineflayer kept them). The client's version data puts `player_info`'s bits 6 and 7 back on
  `update_list_order` and `update_hat` (minecraft-data names them the other way round from 1.21.4 to 26.1: a player
  hiding the hat layer came as list order 1 and jumped to the top of everyone's list). `belowNameLine(holder)`
  (`src/mineflayer/scoreboardCompat.ts`) gives the game's line under a name tag (`Entity.belowNameDisplay`) for the
  renderer. Checked on a scratch vanilla 26.1.2 server with two protocol players and RCON. Not done: the below-name line
  drawn under name tags (the renderer's), upside-down faces (Dinnerbone, Grumm).
- **Social Interactions** as the game has them (`src-patches/0059-social-interactions.patch`, 2026-12-11, read from the
  26.1 client's `SocialInteractionsScreen`, `PlayerEntry`, `PlayerSocialManager` and `ChatListener`): P
  (`general.socialInteractions`, the game's `key.socialInteractions`, rebindable; not F3+P) opens the game's screen in
  multiplayer — a server, or this browser's world opened to others —, and in single player (this browser's world, a
  private world) puts `multiplayer.socialInteractions.not_available` in the action bar instead; the Game Menu's "Player
  Reporting" (`menu.playerReporting`, beside Options… as in the game) opens it above the menu. The screen
  (`src/react/SocialInteractionsScreen.tsx`: the game's places and sizes, its sprites from mc-assets — the same files as
  the jar's —, its texts from the language table): the server's name and its count of players, All / Hidden / Blocked, a
  search box that has the focus (16 characters; P is typed there, closes the screen elsewhere), the rows sorted as the
  game sorts them (the player first, without buttons; the players this connection saw in the world and gone since,
  "Offline", their face darkened), per player Hide in Chat / Show in Chat with their 0.5 s tooltips and the game's chat
  line ("Chat messages from … will be hidden"), and Report greyed, "The reporting service is unavailable": the servers
  play in offline mode and the client has no Microsoft account, so, as in the game then, nobody is blocked (Blocked
  stays empty, its "Manage with Microsoft account" inactive). The hidden players are kept for the page's session, as the
  game keeps them for its run (`src/socialInteractions.ts`, never saved). The chat leaves out a hidden player's chat
  messages (their sender's UUID) and, with Chat > Hide Matched Names (`hideMatchedNames`, on as in the game), a system
  message naming one as `<name>`; other system lines, disguised chat and the action bar stay. Checked 2026-12-11 with
  two headless guests (fr-FR) on a scratch vanilla 26.1.2 server behind a dev Orthros server: P and the menu's button
  opened it, the French texts, B hidden (its chat line, the Hidden tab, its status), B's chat and a tellraw `<B> …` not
  shown to A while another system line was, shown again and B's next line seen, B gone marked "Hors ligne", the single
  player line in the action bar. Not done: the game's one-time "Press P to open" tutorial toast on a first multiplayer
  join (for the shared toasts the advancements' work brings), and the chat log's order (players with signed recent
  messages first: offline servers sign none).
- **Operator tools** as 26.3 has them (`src-patches/0076-operator-tools.patch`, 2026-12-11, read in the 26.3 client jar
  with javap: `AbstractCommandBlockEditScreen` and its block and minecart screens, `StructureBlockEditScreen`,
  `JigsawBlockEditScreen`, `TestBlockEditScreen`, `TestInstanceBlockEditScreen`, `WorldOptionsScreen` without an
  integrated server, `InWorldGameRulesScreen`; the client's `src/opTools.ts`, `src/opToolsProtocol.ts` and
  `src/react/{CommandBlockScreen,StructureBlockScreen,TestBlockScreens,GameRulesScreen,OperatorScreens}.tsx`). A
  game-master block's screen opens where its use takes the click (`useItemHands.ts` calls `openGameMasterBlock`, the
  minecart's interaction `openMinecartCommandBlock`, through `src/mineflayer/gameMasterUse.ts`, which `opTools.ts` fills
  in at load: `useItemHands.ts` imports nothing of the page, so `useItemHands.test.ts` still runs in Node), when the
  player may use those blocks as the game decides it (`Player.canUseGameMasterBlocks`: creative and the game master
  permission, the server's entity statuses 24-28) and the connection has the packet; otherwise the click goes on to the
  held item, as for anyone else. Command block: its command (32 500 characters), the previous output and its O/X toggle,
  Mode (Chain, Repeat, Impulse), Conditional and Always Active / Needs Redstone, all off until the block's data comes
  from the server, which sends it as the block is used; command block minecart: its command from its metadata. Structure
  block: Save, Load, Corner (Data with Alt held) and each mode's fields, SAVE / LOAD / DETECT, mirror and rotation; its
  packet is written by hand (`structureBlockPacketBytes`, with `serverDialogs.ts`' `varInt` and `mcString` and
  `serverIntegration.ts`' `serverboundId`), as the game writes it — minecraft-data's 26.1 and 26.3 definitions have its
  seed as a varint and its flags as a four-value mapper (a unit test reads the bytes back with minecraft-protocol).
  Jigsaw block: pool, name, target, final state, priorities with their tooltips, the joint type for a jigsaw facing up
  or down, Levels, Keep Jigsaws and Generate. Test block (mode and message) and test instance block (the test's id, its
  description from the server — INIT, then QUERY as it is typed —, size, rotation, entities, Reset and Load, Save
  Structure, Load and Run). The Game Menu on a server the client speaks 26.1 or later with has 26.3's row [Options...]
  [World Options...], Player Reporting going to its icon (`pause_menu/player_reporting`), centred in the row above;
  World Options: Difficulty with its lock (Apply Changes asks "Lock World Difficulty" first) and Edit Game Rules...,
  inactive with the game's tooltips without the permission; Edit Game Rules: "Retrieving game rules...", then the rules
  the game knows (`GAME_RULES`, read from 26.1.2's and 26.3's `GameRules`: the same 59) among those the server sends, by
  category as the game sorts them, a search box (name, id, category, description), each rule's tooltip (id, description,
  default), ON/OFF or a number in red when out of range (Done off), Done sending the rules changed, Cancel or Esc with
  changes asking "Game Rule Changes" first. Both close when the permission is lost. Every text is the game's (`fr_fr`).
  Checked 2026-12-11 in a headless browser (fr-FR) on a scratch vanilla 26.1.2 server (command blocks on) behind a dev
  Orthros server, as an op in creative, what the server stored read back over RCON: a command block made chain and
  conditional with its command ("Commande définie : …"), a minecart's command, a structure block's name and position in
  Save mode then Load mode with integrity 0.5, seed -5 and rotation 180, a jigsaw's name, a test block's mode and
  message, a test instance block's status ("Aucun test"), difficulty Easy to Normal, keep_inventory on and
  random_tick_speed 7, then deop closing World Options and leaving Edit Game Rules and the command block screen shut.
  Not done: command suggestions in the command field (the chat's controller is the chat's), the structure block's
  client-side preview (its bounding box drawn by the renderer), Restrictions... (26.3's chat restrictions), the single
  player's World Options (this browser's world speaks 1.21.4: no game rule packets; the private worlds keep Open to LAN
  in that place), and buttons' long texts scrolling (cut at their edges).
- **What a server says about itself** beyond its world, handled as the game's client does
  (`src-patches/0064-server-integration.patch`, 2026-12-11, read in 26.1's ClientCommonPacketListenerImpl, DialogScreen
  and their kinds; the client's `src/serverIntegration.ts`, `src/serverDialogs.ts`, `src/react/ServerDialogScreen.tsx`,
  and minecraft-protocol's patch). **Cookies** (`store_cookie`, 5 KiB at most as the game's codec reads them — more ends
  the connection with its "Network Protocol Error"; `cookie_request` in the login, configuration and play states) kept
  for the connection and the one a transfer opens, nowhere else. **Transfers** (`/transfer`): to a server of the version
  (its address, or its `public` name and port, from `status`; joined with the server list's client version) or to one
  of the player's own private worlds (its address, `w-<id>.<manifest>`: started first, as its Play button does), followed
  in the same page as the game follows them (ClientCommonPacketListenerImpl.handleTransfer: the session left at once as
  its Disconnect leaves it — nothing its server still sends shows a screen —, the game's connecting screen while
  Orthros looks the destination up, with the menus it came from under it — where its Cancel goes back; since
  `src-patches/00NN-connection-and-settings-packets.patch`: the page reloaded before, a second connection in the same
  page having lost the in-game interface until "Joining and leaving" fixed that), with the game's TRANSFER intention and
  what its TransferState carries — the cookies and the "Chat messages can't be verified" notice already shown, in the
  new connection's own options (`transfer`): a connection cancelled or failed before its bot leaves nothing behind for
  the next join of that address — the gateway lets that opening through under the players' names check (a private world
  for its owner only, as any join), the target accepts it only with `accepts-transfers=true` (FC2M2 and the private
  worlds' servers: false, so today a transfer ends on the target's "This server does not accept transfers", under the
  game's title for a transfer's connection that failed: "Connection failed while transferring to the server") —; any
  other host gets the game's screen of a transfer that failed ("Connection failed while transferring to the server")
  with Orthros' reason and "Back to Server List" (mineflayer's `velocity.js` no longer leaves the player frozen: the
  connection ends). Not carried: the players seen. **Server links** (`server_links`): the pause menu's "Server Links..." (the `minecraft:server_links`
  dialog), each link opened after the game's link confirmation, and the disconnect screen's "Report To Server" after a
  protocol error (its bug report link). **Dialogs** (`show_dialog` in configuration and play, a `minecraft:dialog`
  registry id or the dialog itself; `clear_dialog`; the registry's `quick_actions` and `pause_screen_additions` tags):
  notice, confirmation, multi_action, server_links and dialog_list with their bodies (plain messages, items) and inputs
  (text, multiline text, boolean, single option, number range), their actions (open_url confirmed, run_command through
  the chat's command rules, suggest_command, copy_to_clipboard, show_dialog, custom and the dynamic templates, written
  as the game writes `custom_click_action` — a length-prefixed optional tag, not minecraft-data's definition, which a
  server reads as a broken packet), `can_close_with_escape`, `after_action` (the "Waiting for Server" screen) and
  `pause` (a private world paused), the warning button and its "Note about custom screens"; the pause menu's additions
  and the Quick Actions key (G, `key.quickActions`); chat texts' `show_dialog` and `custom` click events. A server's
  screen goes at the play phase's login and at each respawn, as the game's level loading screen replaces it; a dialog
  sent while the world loads (on joining, the commonest use) is shown once the world is (the client's loading end puts
  away every screen but its own); under a link's confirmation a dialog keeps its inputs' values. **The code of conduct**
  (configuration) is shown before joining — "Acknowledge" or "Disconnect", "Do not notify again for this Code of
  Conduct" kept per server address and text hash in this browser — instead of minecraft-protocol accepting it unseen.
  Not done: dialog item bodies' components beyond the item's own look, `custom_report_details` (nothing to show without
  the game's crash reports).
- **Resource packs** as the game takes them (`src-patches/0078-resource-packs.patch`, 2026-12-11, read in 26.3's
  ClientCommonPacketListenerImpl and its PackConfirmScreen, DownloadedPackSource, ServerPackManager,
  PackSelectionScreen, TransferableSelectionList, PackFormat; the client's `src/resourcePack.ts`,
  `src/resourcePackStack.ts`, `src/serverResourcePacks.ts`, `src/react/ResourcePacksScreen.tsx`,
  `src/react/ServerPackPrompt.tsx`, and mineflayer's patch). **The player's packs** are kept as the game keeps its
  resourcepacks folder — each pack a zip (or, from an earlier release, a folder) of the browser's storage, `file/<name>`
  —, several selected in the player's order (`options.resourcePacks`, the game's options.txt list; an earlier release's
  one pack carried over) and stacked: each file is the highest pack's that has it, a namespace's `sounds.json` merged as
  the game merges it (`replace`); all of them read through one folder (`/resourcepacks-in-use`, the client's
  `fs.promises` sending its paths to the stack), so textures, models, item definitions, the interface's sprites and
  sounds take the stack without each knowing it. **Options > "Resource Packs..."** opens the game's screen: the title,
  the drop hint and the search box, the Available and Selected lists (200 pixels each side of the middle: pack.png,
  name, two lines of description; pointed at, the icon's select / unselect / move up / move down arrows), the game's own
  pack ("Default", the jar's pack.png — lock.json `vanillaAssets` `/pack.png`, at the jar's root) fixed at the bottom of
  Selected and a server's packs at its top, a pack for another format (min_format / max_format, pack_format and
  supported_formats against 26.3's 97.1) on dark red, asked about before it is selected; Done — or Escape — applies the
  selection when it changed. A browser has no packs folder: "Open Pack Folder" picks pack zips to add, files and folders
  dropped on the screen are added after the game's question (`pack.dropConfirm`, the non-packs listed by
  `pack.dropRejected`), a zip dropped elsewhere that is a pack (pack.mcmeta at its root, no world) opens the screen with
  that question, and a pack of the player's can be removed from the browser (the cross on its row, Orthros' own: the
  game deletes files in its folder). **A server's packs** (`add_resource_pack`, before 1.20.3 `resource_pack_send`): an
  address that is not http(s) is answered `INVALID_URL`; with the server's "Server Resource Packs" at Prompt (the
  default) — or Disabled and the pack required — the game's question (its texts, the server's message under them; Yes /
  No, or Proceed / Disconnect for a required pack; Escape the second; several packs pushed meanwhile, one question), and
  the answer saved as the server's setting (Enabled / Disabled: the saved server's `resourcePackStatus`, else kept by
  address for the version's own servers; the client's older global option only as a default — gone from the Options
  screen); accepted: `ACCEPTED`, the download (250 MiB at most, its SHA-1 checked when the server gives one, kept in the
  browser by it — OPFS, ten at most — so a known pack is not downloaded again, the game's download toast), `DOWNLOADED`,
  the packs in use made again (the server's over the player's, the last pushed highest), `SUCCESSFULLY_LOADED`; a failed
  download `FAILED_DOWNLOAD` and the others not in use `DISCARDED`, packs that do not load `FAILED_RELOAD`; declined:
  `DECLINED`, and for a required pack the connection left with the game's "This server requires a custom resource pack".
  `remove_resource_pack` takes one (or all) out of use; leaving the server takes them all. Answers per pack UUID,
  mineflayer's automatic acceptance in the configuration phase off (`bot.manualResourcePackReplies`, its patch: the
  server holds the configuration until the player answers). **No request to another site**: a server's pack is fetched
  from this site's pack route only (with the player's session, the route being the version's; no redirection followed)
  — an address of that route, `/ports/minecraft/<manifest>/packs/<sha1>.zip`, or Orthros' copy of a pack the manifest
  declares (since wave 4 `outside-requests-hardening`, no other address of this site: its routes are not packs, some act,
  one redirects to Google) (`servers[].resourcePacks: [{
  url, sha1 }]`, the address the server sends, e.g. server.properties `resource-pack`, and its SHA-1): `minecraftPacks`
  (minecraft.js) fetches it once, checks its SHA-1, keeps it in `--minecraft-packs` (default
  `<learn>/../minecraft-packs`: `/var/lib/orthros/minecraft-packs` live, the service's state directory
  `/var/lib/private/orthros/`, in its backups — at most the packs the manifests declare —; a `<sha1>.zip` put there by
  hand is checked, never fetched) and serves it at `/ports/minecraft/<manifest>/packs/<sha1>.zip` (cached for good, the
  library's access rules as every port path), `config.json` telling the client (`serverResourcePacks`); an undeclared
  hash is not found (nobody's proxy) and any other address fails its download unasked. FC2M2 sends no pack today. A
  pack's `sounds.json` names files of the packs in use only, as the game reads it (`packSoundFile` in the client's
  `src/sounds/soundsMap.ts`: a resource location, `assets/<namespace>/sounds/<path>.ogg`; the client played a name
  starting with http:// or https:// straight from that address): an entry that names no file a pack can hold is none —
  the event's other entries, none left nothing when it replaces the game's event, else the game's sound.
  `dev.sh serve` takes `ORTHROS_MC_SERVER_PACKS` (a JSON list for the first server). Check (scratch, 2026-12-11): a
  vanilla 26.1.2 server with a required pack, the client on 26.1 — the question declined (connection left with the
  game's message), accepted (ACCEPTED, DOWNLOADED, SUCCESSFULLY_LOADED, the pack on top), rejoined (Enabled: no
  question, the browser's copy, no request), left (the pack out of use); two packs of the player's stacked and
  reordered; no outside request. Not done: the game's built-in Programmer Art and High Contrast packs, a resource pack's
  fonts and shaders (the client reads none; its language files since "The game's font"), the server's packs in single player (Space Squid sends
  none); the browser's copies of servers' packs (`orthros-minecraft-server-packs` at the root of the site's OPFS, ten at
  most) are not on Orthros' storage screen, which lists only the folders it knows.
- **Languages** (2026-12-10): the game's own texts in the player's language, as the game shows them. When a release is
  installed (`install-engine.mjs`; `dev.sh serve` for a dev build), `tools/minecraft/lang.mjs` puts in it
  `app/lang/<locale>.json` for each locale of `lock.json` `languages` (`fr_fr` today): Mojang's lang file of the
  client's version (26.1, its data) with the servers' (26.3) over it — each followed from its version's JSON
  (piston-meta, by its SHA-1) to the version's asset index to the object (resources.download.minecraft.net; SHA-1 and
  SHA-256 pinned) —, plus what ViaBackwards (on the servers) turns into English for a 26.1 client: a key of 26.2 or 26.3
  becomes its English text in what the client receives, so that text is mapped back to the locale's text of the key, and
  its names of the new items (`vb.item.<id>`, a translate with an English fallback) to the locale's name of the item
  (`translation-mappings.json` of its plugin jar, version and SHA-256 pinned: the servers' own jar with
  `--viabackwards-jar`, which `build.sh` gives when FC2M2's plugin is the lock's, else that release downloaded; a new
  ViaBackwards or server version, a new pin). Downloads are kept by their digests in
  `/tmp/orthros-scratch/mcbuild/cache/lang` (`--lang-cache`; checked at each use), so an install or a dev server without
  the network works from that cache; `dev.sh serve` goes on without languages when the step fails (the client then stays
  in English). French: 9,565 texts, 634 KB (106 KB in brotli), fetched once by a player from this site, never from
  another. The release's `config.json` lists its languages (`supportedLanguages`), which `clientConfig` passes to the
  client: Options > Language ("Français (France)", "English (United States)"); the default is the Orthros page's
  language (`src/web/lang.js`: the visitor's flags, else the browser's) as a locale the release has (client-patch.js: fr
  → `fr_fr`), else English. The client (`src-patches/0009-french-game-data.patch`, `src/gameLanguage.ts`) lays the
  player's table over its English (minecraft-data's en_us) — optional: a table that cannot be had (a request cut on a
  thin link, a broken file) leaves the client's English, never stops a join, and is asked for again at the next one — in
  every version's data, in place — as the client restores a version's data (`shims/minecraftData.ts`) and again once the
  table is loaded (`connect.ts` `loadMinecraftData`) —, so that what reads it follows: chat, join and death messages,
  titles, container names, boss bars (chatUtils, prismarine-chat, the inventory's titles), the pause screen, the in-bed
  screen, Options > Controls in game, and the names of items, blocks, entities, effects, enchantments and biomes,
  rewritten from their keys (an item's own key, else its block's; a wall banner's its banner's; Bad Luck is
  `effect.minecraft.unluck`): the hotbar's name, tooltips, the recipe guide and its search, the enchanting table, the
  effect boxes (which showed the effect's id, `MiningFatigue`). The death screen's title and buttons are the game's
  (`deathScreen.title`, `deathScreen.respawn`, `deathScreen.titleScreen`: "Vous êtes mort(e) !", "Ressusciter", "Menu
  principal"). 12 French texts put their arguments in another order (`%2$s … %1$s`), which the text components' reader
  follows. The locale goes to the server in the game's form (`fr_fr`, where the client sent `fr-FR`), from the
  configuration state's Client Information on (the protocol library sent `en_us` there; `webFeatures.ts`); a change in
  Options applies at once and is sent. The interface's font is the game's, Mojangles (the client's own copy), for its
  `minecraft` family too (both inlined in the CSS: no text drawn before the font; each family is used alone somewhere
  and one `@font-face` has one name, so the 72 KB font is in the sheet twice — brotli sends it once, the sheet is 46 KB
  on the wire against 52.6 KB with Minecraftia, and the page parses 87 KB more): Minecraftia, its former face, has no é,
  è, É, À, Ê, Œ or ’, which then came from a system font in the middle of a word; Mojangles has every character of the
  French file but four arrows — the game's own font draws them all since "The game's font" (Mojangles stays as its
  stand-in).
- **The interface's language** (`src-patches/0031-french-interface.patch`, 2026-12-11): the client's own screens in the
  player's language too — the title screen, the server list and its forms, the world list and creation, the settings
  screen (tabs, rows, descriptions, choices, costs; its search finds a row by its French, accents aside), the pause
  screen, loading and disconnection statuses, notifications, dialogs, books. The client hands each of its texts (English
  in its sources) to its language layer (`window.translateText`, through `translate()`, its Button, Slider,
  SelectOption, Notification and loading screen), which Orthros fills (`src/uiLanguage.ts`, its tables
  `src/uiLanguageTexts.ts`): a text the game has for the same button or label is the game's, from the game's language
  file (`GAME_TEXTS`: Singleplayer → `menu.singleplayer` "Solo", Done → `gui.done` "Terminé", Render Distance →
  `options.renderDistance`), the game's spelling; a text only this client has is Orthros' translation
  (`ORTHROS_TEXTS.fr`, written as the game's French writes: vous, a space before : ! ?, the game's words); texts made of
  parts (a server's kick reason under the game's "Connexion perdue", "Pack de ressources : Oui", "Proxy : 127.0.0.1",
  "Préparation de la zone d'apparition : 40 %") by rules. The private worlds' screens (`src/orthrosWorlds.ts`) go
  through it too: their game texts by key, Orthros' own (tabs, refusals) in its table — one layer, one form of address.
  A button sized for an English label grows with a longer one (the server list's Join, "Rejoindre"). In English the
  client's texts stay its own, but where the game's text is written in the source by its key (the title screen's
  Singleplayer, Multiplayer and Options..., the world creation's Game Mode and World Type, books' labels: `uiText(key,
  english)`). A language change redraws the interface at once (`gameLanguageState`, `gameLanguageState.ts`: React's
  whole tree drawn again, nothing mounted again — the chat keeps its lines —; a Button translates its texts before they
  are painted and again from their English at a change); the title screen waits for the player's language to be known
  (at most 5 s), so no English shows first. The title screen has the game's language button (the globe of its row of
  icon buttons above Options..., as 26.x places it — "The title screen and the menus' backgrounds" —, `icon/language`
  of the game's sprites) when the release has languages: the game's Language screen, each language by its own name.
  The inventory library (minecraft-inventory, its patch) takes its texts from the provider (`translateText`: a key and
  its English): the anvil's cost and "Trop cher !", the enchanting table's tooltip as the
  game's (the clue, its lapis-lazuli and levels), the beacon's powers and effects, the default titles of windows a
  server names none (`container.*`), the item list's search and the recipe view. Its "Inventaire" label is "Inventory
  screens"'. Kept in English on purpose: the join links' titles client-patch.js hides by them. The owner's layout of the
  world creation (the game mode on the screen itself, no "Save Type: Java") is in the source now; client-patch.js's
  renaming and opening by English texts stay for the releases before, a no-op for these. `tools/minecraft/check.mjs` (a
  French browser) checks the title screen, the Options screen (the game's — "Graphismes..." — or, before "The Options
  screens", the client's settings' Quick tab) and the pause screen in French (FRENCH, part of RESULT) when the release
  has this layer (`window.translateText`) and the game's French; a release before it is checked without (FRENCH: not in
  this release). Left in English: its mods page, Microsoft sign-in and VR screens (the mods page and the VR settings no
  longer reached from the Options since "The Options screens").
- **The game's font** (`src-patches/00NN-text-styles-and-fonts.patch`, 2026-12-11; read in 26.3's FontManager,
  FontSet, BitmapProvider, UnihexProvider, SpaceProvider, LanguageSelectScreen, FontOptionsScreen, Window): every text the
  client draws — its screens, the chat, the inventory's, the name tags and signs it draws on canvases — is drawn with
  the game's own default font, where it had Mojangles alone (250 characters, and other advances than the game's for the
  space, f, k, l, ', (, ), *, œ, …, — and more: a line came out wider than the game's). At a release's install
  `tools/minecraft/fonts.mjs` (install-engine.mjs, dev.sh serve; `lock.json` `fonts`) makes the game's font chain
  (`font/default.json`: the space provider, the sheets `ascii.png`, `nonlatin_european.png` and `accented.png`, then GNU
  Unifont) into TrueType fonts in `app/fonts/`, each glyph as the game draws it — a sheet glyph its opaque pixels, its
  advance its last opaque column + 1, then + 1; a Unifont glyph its 16 rows at half a pixel, trimmed to its opaque
  columns unless the definition sizes its range, its advance half its width + 1 —, one pixel of the font 100 units of a
  1,000-unit em (0.1em, as Mojangles) with Mojangles' vertical metrics (lines keep their height and baseline):
  `default.ttf` (the space and the sheets' Latin, punctuation, currency signs and arrows — every character of the game's
  English and French texts but ∞ —, 6.7 KB brotli), `sheets-<n>.ttf` (the rest of the sheets: Greek, Cyrillic,
  symbols…), `unifont-<n>.ttf` (Unifont's 114,432 glyphs in 437 slices of whole 256-character blocks),
  `unifont-jp-<n>.ttf` (its 9,813 Japanese variants), `space.ttf`, `fonts.json` (which file has which characters) and
  Unifont's licence; 37 MB in all (4.6 MB brotli), of which a page fetches only what its text uses. The client
  (`src/gameFont.ts`) adds them as font faces of the families its text is drawn with (`mojangles`, `minecraft`; faces
  added by script come before the stylesheet's Mojangles, which stays for a release without `fonts/`), each with its
  characters (`unicode-range`): `default.ttf` loaded first and put in use whole (until then the text stays in Mojangles,
  never invisible: one request of 6.7 KB at startup, plus `fonts.json`'s 1.6 KB), the others fetched by the browser when a text
  has one of their characters — fr_fr's four arrows (`mirror.left_right` "← →"), a Cyrillic or Chinese name in the
  chat. Widths measured in the font (`react/guiText.ts`, obfuscated text's same-width characters in `textGlyphs.tsx`) are
  measured again when the faces change. **Options > Language...** is the game's screen (`react/LanguageScreen.tsx`,
  where a list of choices was: the title and search box in a 36-pixel header, the languages each by its own name on an
  18-pixel row, the chosen one framed, in the 53-pixel footer "(Certaines traductions peuvent être inexactes)" in grey,
  **Font Settings...** and Done; a double click or Enter chooses and closes, Done applies, Escape leaves it), opened from
  the title screen's globe, the Options and the client's settings alike. **Font Settings** (the Options screens' `font`
  page) has the game's two options: **Force Unicode Font** (`options.forceUnicodeFont`: the game's `font/uniform.json`,
  every character but the space from Unifont — its Latin loaded before the switch —, the GUI scale made even as
  Window.calculateScale makes it) and **Japanese Glyph Variants** (`options.japaneseGlyphVariants`, on where the
  system's language is Japanese: Unifont's Japanese variants before its other CJK glyphs). The inventory library's runs of
  text (item names, lore, titles) are drawn by the client's own renderer (its patch: `setTextPartRenderer`): bold as the
  game's second copy a pixel to the right and a pixel wider a character, obfuscated text as random characters of the same
  width changing every tick, where it drew bold heavier and obfuscated blurred. Name tags draw bold the same way and
  measure their plate from it (the renderer's patch: `componentLineWidths`), and their `translate` parts (a team's
  prefix or suffix) in the player's language. **A resource pack's language files** (`src/packLanguages.ts`) are read as
  the game's ClientLanguage reads them — each pack in use, the lowest first, every namespace's `lang/en_us.json` then the
  player's language's — and laid over the game's own: the game's English, the packs' English, the game's language, the
  packs': an item, a block, a subtitle, a button renamed (the interface drawn again: `gameLanguageState.revision`).
  **A stalled language request never holds up a join**: a join waits for the player's language 5 s at most, then goes
  on in English and takes the language when it comes; a request is given up after a minute (the next join asks again).
  Check (2026-12-11, the dev server, a French guest on FC2M2): "Hello World!" 57 pixels and the space 4 (Mojangles: 61
  and 5), fr_fr's arrows, œ « » — ½ ∞, Greek, Cyrillic, Chinese, Korean and Japanese in the game's glyphs (the slices
  fetched as the text needed them), the Language and Font Settings screens, Force Unicode Font on and off, a pack's
  `fr_fr.json` renaming the diamond and the title screen's Solo, a name tag's `translate` part drawn in French and a bold
  name a pixel wider a character; no request to another site. A first visit and join at 85 KB/s: the world shown at
  70.7 s with 4,457 KB over HTTP (r6: 71.8 s, 4.6 MB), the font's share 9 KB (`fonts.json` and `default.ttf`, one
  request each; no slice needed). Not done: obfuscated text and bold in a name tag drawn
  once (the game animates obfuscated name tags), Unifont's half-pixel bold and shadow offsets (the client offsets every
  font by one pixel), a pack's own fonts (`font/*.json` of a resource pack), the Japanese default from the browser's
  language rather than the system's.
- **Advancements, statistics and toasts** as the game has them (`src-patches/0049-advancements-stats.patch`, 2026-12-11;
  read in the 26.3 client jar, which Mojang no longer obfuscates). The client keeps the player's advancements as the
  game's client does (`src/advancementsTree.ts`: ClientAdvancements, AdvancementTree, AdvancementProgress — an
  advancement is in the tree once its parent is, removing one removes what hangs from it, done when each criteria group
  has one criterion obtained) and every statistics reply since the player joined (the server sends only what changed
  since its last reply, and mineflayer's creative.js asks too); `src/advancements.ts` reads the packets and sends the
  game's.
  - The **Advancements** screen (the game's key, L, rebindable — `general.advancements` —, and the pause menu's row
    under Back to Game, "Progrès | Statistiques", as the game's): 26.3's AdvancementsScreen in the interface's pixels —
    the 252 × 140 window, the tabs (8 above, 8 below, 5 on each side; drawn when there are two or more; a root without
    a background has none, as in 26.3), the tab's tiled background, the connectors (black outline, then white), the
    task, goal and challenge frames obtained or not, the icons (the inventory's item renderer), drag and wheel within
    the tree's bounds, the hovered advancement's box (title, "n/m", description in its frame's colour, the rest
    dimmed), hidden advancements only once done, the empty screen ("Il semble qu'il n'y ait pas grand-chose ici...")
    when there is no tab — a new player's, as in the game: the server shows nothing until a first advancement. It opens
    on the first tab, as 26.3 does, tells the server the tab shown (`advancement_tab` opened_tab) and its closing
    (closed_screen), follows `select_advancement_tab`; L or Done closes it. A data pack's own background texture (a
    resource pack's) is drawn as the missing texture.
  - **Toasts** (`src/react/Toasts.tsx`, ToastManager): five slots of 32 pixels at the top right, over the screens, none
    with the interface hidden (F1); each slides in and out in 600 ms with ui.toast.in / ui.toast.out. The advancement
    toast (5 s): "Progrès réalisé !", "Objectif atteint !" (yellow) or "Défi accompli !" (#FF88FF, with
    ui.toast.challenge_complete), its title and icon; a title of two lines shows the header for 1.5 s, then the title.
    As in the game, one comes for an advancement done in an update that is neither the login's (reset) nor silent
    (`showAdvancements`), whose display has show_toast. `addToast` takes the other kinds (the recipe book's…).
  - The **Statistics** screen (the pause menu): 26.3's StatsScreen — asks the server (request_stats), "Récupération des
    statistiques..." until its reply, then the tab bar General / Items / Mobs (a tab with nothing inactive, "Aucune
    statistique n'a été trouvée." over it) and Done. General: every custom statistic, by its name in the player's
    language, formatted as the game (StatFormatter: integers, tenths, cm / m / km, s / min / h / d / y); Items: the
    items with a statistic, six columns (mined — a block's —, broken, crafted, used, picked up, dropped), sorted by a
    click on a column's header (down, up, none), the item's name over its icon; Mobs: "Vous en avez tué N" / "Cette
    créature ne vous a jamais tué".
  - The tables (`src/statsRegistry.ts`) are generated from Mojang's 26.1.2 server by
    `tools/minecraft/StatsRegistry.java` (Java's source launcher over the installed server's class path, see its
    header): the custom statistics' registry order (their ids on the wire) and formatters, and the blocks and items
    whose counterpart has another name (Block#asItem, BlockItem#getBlock: wall torches, crops, seeds…). 26.1's custom
    statistics are known, 26.2's (the same) and 26.3's (the tool run on Mojang's 26.3 server: 26.1's tables with
    `sleep_in_straw_bed` after `sleep_in_bed`, and the poplar signs and potted sapling, in `src/advancementsTree.ts`):
    on the older versions offered, General is empty (Items and Mobs read the version's own ids from minecraft-data). The
    pictures are Mojang's sprites as the client's mc-assets dependency carries them (identical to 26.3's), bundled.
  - Single player in the page (Space Squid) has no advancements and never answers the statistics request (the screen
    waits, as the game's would); the private worlds (Mojang's server) have both. Checked 2026-12-11 in a browser slot
    (dev build): on a scratch vanilla 26.1.2 server, advancements granted over RCON gave the three kinds of toast, the
    tabs, tree and hover boxes as above, Statistics' three tabs and sorting; on FC2M2 (Paper 26.3) as a guest that only
    looked, the empty Advancements screen and Statistics; no request outside the site. Not done: the Notification Time
    option (toasts' display time), resource packs' versions of these sprites, the tutorial toasts (the recipe toast is
    "The recipe book"'), the icons'
    enchantment glint, keyboard navigation of the tabs and a selected row in the lists.
- **The interface**: what the client adds to the game's is gone (`src-patches/0015-strip-non-vanilla-ui.patch`,
  2026-12-10), its options kept for whoever wants them back: its status icons at the top left (chunks loading, files,
  errors, a weak connection: `disabledUiParts` `['indicators']` by default, Options > Client Settings... > Game
  Indicators), the clock and battery of its own full screen (`topRightTimeDisplay` `never`), `@name` mentions —
  highlighted, and a list of names at `@` (`chatPingExtension` off) —, the own name in cyan in the tab list, the red X
  over the open chat (Esc closes it; a phone keeps its button), the network diagram of the pause screen (names, proxy,
  latencies — and its ping every second while the screen was open), the join timer in the bottom left corner of the
  pause and loading screens ("1.53/0.06": `LoadingTimer`, its times still kept in `loadingTimerState`). The pause screen
  says what the game says, from the game's language table (`loadedData.language`: the player's language when the client
  has it, English otherwise): Game Menu, Back to Game, Options..., Disconnect on a server and Save and Quit to Title in
  single player (the client's "Disconnect & Reset" and "Save & Quit"); its background, and every menu's (`.backdrop`),
  is the game's since 1.20.5 — what is behind blurred by Menu Background Blur under a light tint (black at 25 %,
  `inworld_menu_background.png`: "The title screen and the menus' backgrounds") — where it was a flat 75 % black.
  Inventories and containers: no "INV 0.1.47" link to npmjs.com nor settings gear; a click beside the window, or W held
  with a click, no longer closes it (Esc and E do; a click outside with an item on the cursor still drops it; with touch
  controls a tap beside it still closes it: a phone has neither key, and the screen covers its pause button); the scroll
  wheel over a slot moves no items and P has no slot-numbering mode (minecraft-inventory's patch); the item list (JEI)
  beside them is off in every mode since the creative inventory (`inventoryJei` `false`; its Item List (JEI) row in the
  client's own settings, Client Settings..., brings it back — and with it R and U over a slot: recipes, uses). Keys the
  game leaves unbound are unbound (zoom C, pick block H — the middle button picks —, map J, console and push-to-talk \`,
  effects panel F7, microphone M, voice menu V), the chat opens on T only (not Enter), and the map's key honours
  `disabledCommands`; a player's own key choices stay. Custom-channel packets were added to the packet replay list even
  when nothing recorded (a list growing for the whole game): only while recording now. These defaults are made in the
  sources, not in the client's config ("The client as served"). The wheel over a bundle is "The hotbar and the slots'
  overlays"' (over another slot it does nothing).
- **The title screen and the menus' backgrounds** as the game's 26.x (`src-patches/0075-title-menus.patch`, 2026-12-11:
  the client's `src/titleScreen.ts`, `MainMenu.tsx`, the CSS of `.backdrop`, `.dirt-bg` and the world list; the
  renderer's `three/menuBackground/classic.ts` in its dependency patch; read in the 26.3 client's classes — `Panorama`,
  `CubeMap`, `CubeMapTexture`, `GuiRenderer`, `TitleScreen`, `LogoRenderer`, `SplashManager`, `SplashRenderer`,
  `SpecialDates`, `GameRenderer`'s blur, the post effect `blur.json` and its `box_blur.fsh`, `Options`):
  - **The panorama** behind the title screen and every menu outside a world (the renderer's classic menu background,
    the default now — `MENU_BACKGROUND_OPTION_DEFAULTS`: the client's floating glass blocks, "V2", stay one choice away
    in the client's own settings (Client Settings..., Menu), and the block data and textures they loaded are no longer
    read for the title screen; the game data a join reads (the newest version's part since "A first join on a slow
    link") is still fetched from it, as before, so that a join does not wait for it — once the
    client's page has loaded: asked for before, its chunk held the page's load, and the Orthros page's loader over the
    title screen, until it was in (at 85 KB/s, the title screen not clickable 30 s after it showed) —, and the menu
    starts once it is in, as the glass blocks did: the panorama's faces never share a slow link with it): the game's
    26.3 faces (its asset index's `textures/gui/title/background/panorama_0..5.png`, 4.7 MB of PNG — the client jar
    has one-pixel stand-ins —, 0.5 MB as WebP quality 75: `tools/minecraft/panorama.mjs`, lock.json `panorama`, put in
    a release's `app/vanilla-assets/` by install-engine.mjs and dev.sh serve; a release without them — HTTP 404 —
    shows the client's own 1.13 one) in one cube map in the game's face order, upside down in it as the game's 1.20
    table of quads shows them; the game's camera (85° vertical, the window's aspect, tilted 10° down: `rotationX(π) ·
    rotateX(10°) · rotateY(−spin)`); its spin, 0.1° a tick in real time (2° a second, whatever the frame rate) times
    Panorama Scroll Speed (Accessibility, 0-100 %: `menuBackgroundPanoramaSpeed`), kept across the menus of the page;
    its fade-in from black over 1 s the first time only. Its overlay (`panorama_overlay.png`) is fully transparent
    since 1.20.5: not drawn; the client's squids and Christmas panorama are gone. Checked against a reference drawn
    from the faces with the 1.20 table and the captured matrix (mean difference 3/255, the WebP's), and the spin
    measured at 2.00°/s. The faces are fetched at a low priority, held when a connection starts (its screens hide the
    menu; a menu not started yet then starts when the menus show again) and taken up again if it fails back to the
    menus; a failed download (the link, not a missing file) is tried again after 5, 20 and 80 s and whenever the menus
    show again — never the old panorama for it. A first visit at 85 KB/s + 100 ms (cold cache, FC2M2 joined from the
    title screen at once, the release with its brotli copies): the title at 41.6 s, in the world at 114.9 s, 9.2 MiB
    of HTTP before, no face (r5: 42.5 s, 115.8 s, 9.2 MiB).
  - **Menu backgrounds** (`.backdrop`, every screen's, and `.dirt-bg`, the world list's, the world creation's: the old
    dirt gone): what is behind — the panorama, or the world — blurred as the game blurs it (Menu Background Blur r,
    0-10, 5 by default: three horizontal and vertical box blurs of 2r + 1 window pixels, a Gaussian of √(r(r + 1))
    pixels — 5.48 at 5 —, `--menu-blur` in CSS pixels over the device pixel ratio and, in the interface's scaled root,
    over the GUI scale: Chrome scales a backdrop filter with its element's transform), under `menu_background.png`
    (black at 64/255; `inworld_menu_background.png` is the same). Measured on a screenshot of the world creation over
    the spinning panorama: the best-fitting Gaussian is 5.48 pixels (0 to 13 tried). Lists (the world list) have the
    game's `menu_list_background.png` (black at 112/255) between its header and footer separators (a row white at
    51/255 and one black at 191/255 above, the same turned over below). Inventories keep the game's gradient, no blur.
  - **The title screen**: Singleplayer, Multiplayer, then 26.x's row of icon buttons (the language's globe, the
    Accessibility Settings of "The Options screens"), then
    Options... and Quit Game side by side, 98 wide each (Quit Game, "Quitter le jeu": back to the Orthros page's game
    list at once, `window.orthrosQuit` of play.js, `shell.quit({ ask: false })` — nothing is in play on the title
    screen; the client's page opened alone has no Quit Game). The splash is the game's: a line of its
    `texts/splashes.txt` (from its client jar into `app/vanilla-assets/`, lock.json `vanillaAssets`), "Merry X-mas!"
    on 24 December, "Happy new year!" on 1 January, "OOoooOOOoooo! Spooky!" on 31 October, one time in the list's
    length "<NAME> IS YOU"; kept while the title screen is the same one, a new one after a world; drawn as
    `SplashRenderer` (at 123, 69 from the screen's top middle, turned 20°, yellow with its shadow, scaled by
    1.8 − 0.1·|sin(2π·t / 1 s)| times 100 / (its width + 32): a long splash is smaller); Hide Splash Texts hides it.
    The fixed "Solo et multijoueur" (the manifest's version label in `splashText`) is gone. Under the logo the game's
    JAVA EDITION (`textures/gui/title/edition.png`), not the client's WEB EDITION. In the bottom left the game's
    version line, "Minecraft 26.3" (the client's `rightSideText`: `clientConfig` gives the version's first client
    version, client-patch.js the player's choice), and nothing else: no build tag opening its authors' GitHub (a long
    press alerted the build date), no "(latest, Downloaded)" status reloading the page on a click. The title screen's
    music is the game's since "Music and the sound mixer". Not shown: Minecraft Realms and the 26.x friends button
    (no such services here), and the copyright line ("Copyright Mojang AB. Do not distribute!": this client is not
    Mojang's).
  - Their options are the game's rows, where the game has them ("The Options screens"): Menu Background Blur (Video
    Settings and Accessibility Settings), Panorama Scroll Speed and Hide Splash Texts (Accessibility Settings), with the
    game's texts and tooltips — not in the client's own settings.
- **Joining and leaving** as the game does (`src-patches/0030-connection-screens.patch`, 2026-12-11: `src/index.ts`,
  `src/connectionExits.ts`, `src/react/AppStatus*.tsx`, `src/loadingProgress.ts`, `src/flyingSquidUtils.ts`,
  `src/react/ServersList.tsx`, `src/sounds/botSoundSystem.ts`; the renderer's `three/threeJsSound.ts` and
  `lib/worldrendererCommon.ts` in its dependency patch). The screens say what the game's say, from its language table
  (`gameText`): "Connexion au serveur..." (ConnectScreen, through the client's own preparation — game data, textures —
  which the installed game has already), "Entrée dans le monde..." through the configuration, then "Chargement du
  terrain..." once the world's login came; a plain bar (no percentage, step line or stall notice), the game's menu
  background (what is behind, blurred — not the old dirt), no dive of the world into view when the screen closes.
  "Annuler" while connecting to a server, until the world's login (none in single player or a private world, as the
  game's level loading): the connection ended, the server list again. A server's world is shown when the game's level
  loading screen closes (26.3's `LevelLoadTracker`, read in its classes — the client's `src/levelLoad.ts` since
  `src-patches/0079-slow-link-startup.patch`, below "A first join on a slow link"): from the world's login, the server's
  word that the level's chunks come (the game event LEVEL_CHUNKS_LOAD_START, sent with the level's weather and time;
  before 1.20.3, which lacks it, the first position), then the one 16×16×16 section holding the camera drawn — or the
  camera outside the build height, a spectator, a dead player (its health 0 told since the login or the respawn:
  mineflayer's own alive flag stays false after a death until a health above 0, which the game's server sends a tick
  after the respawn's level event) —, at most 30 s after the login; the columns around are drawn in view afterwards, as
  in the game (r5 waited for the player's column and its eight neighbours, every section of them finished); single
  player keeps its own wait (2 chunks). Space Squid sends that event too, as the game's `PlayerList.sendLevelInfo` does
  — after the login (before its chunks), a respawn, a world change (portal, `/mv`) —, since the same patch (its
  dependency patch: `playerLogin.js`, `respawn.js`, `world.js`'s `sendLevelChunksLoadStart`): it sent none, so a guest
  of a browser world opened to LAN and every respawn in single player would have stayed on the screen until its 30 s
  timeout (still so for a guest whose host's page is of a release before this patch: its Space Squid sends no event, so
  each join and respawn there waits the 30 s until the host loads its page again). A browser world's LAN guests get the
  LAN game mode in their login, as the game forces it (`PlayerList.placeNewPlayer`; the client's
  `localServerMultiplayer.ts`, the same patch: set once Space Squid has read the guest's saved data, before the login
  packet): it was given at their spawn, which Space Squid sends after all their first chunks, so with the screen closing
  on the camera's section a guest played its saved mode meanwhile (survival for 3.2 s in the integration's browser run,
  `check-lan.mjs` now reading the mode the moment the world shows). Space Squid also answers a respawn
  asked by name (`respawn.js`: `client_command`'s action is a mapper in every version's protocol, so a parsed packet — a
  LAN guest's — says `perform_respawn` where the page's own player's in-memory one says 0): a guest of a browser world
  never came back from the death screen, and the client's Auto Respawn option (mineflayer's own respawn, by name) did
  nothing in single player. `squid-check.mjs` checks the level event after the login and a respawn, and a respawn asked
  by name (its bot without mineflayer's auto respawn, as the client's default). Checked 2026-12-11 in a browser (dev
  server, SwiftShader, one run; the packets read in the page): on a scratch vanilla 26.1.2 server (the private worlds'
  server, the client on 26.1), a death 3000 blocks from the spawn: respawn, position, the level event, then the health
  20 a few ms later (the stale-alive window), the screen closed on the camera's section 0.86 s after the respawn; in the
  browser's single player the host's death respawn closed on its section after 1.5 s (the old world's columns there: the
  renderer's quiet), `/changeworld nether` and back after 0.36-1.25 s, a LAN guest's first join on its section 7.3-7.8 s
  after its double click (its page loaded before); that guest's respawn found the bug above (fixed, then checked by
  `squid-check.mjs`, not again in a browser). A respawn — after death, through a portal, a dimension change — shows
  "Chargement du terrain..." again by the same rule from the respawn (its section counts once its column was drawn again
  since — the old world's, at the same coordinates, may still be on screen —, or once the renderer is quiet 1.5 s). A
  disconnect is the game's DisconnectedScreen: its grey title — "Échec de connexion au serveur" before the login
  succeeded (the gateway's name refusal, a server offline), "Connexion perdue" after —, the reason once (the server's,
  formatted; "Délai de connexion expiré" for a silent connection, "Fin du flux" for a closed one, the error's message
  without its stack for a client error), one button: "Retour à la liste des serveurs" after a server, "Retour au menu
  principal" after a world or from the death screen — no client details (server, proxy, version, name, release, last
  status, last packet), Reconnect, Reset App, packet inspection, Authenticate or proxy bypass, no R to reconnect. A
  connection to a server only (a private world's too): single player and a peer's world keep the client's own error
  screen, whose Reconnect (a reload) is what recovers a local server that failed. Leaving (the pause screen's
  Disconnect, the death screen's Title Screen) and that button go back to the menus without reloading the page (single
  player's own server still reloads: its world, files and workers are the page's): the server list after a server, the
  title screen after a world. The menus come back at once, the session's world reset before their background starts. The
  session's connection ends there too: its own end first (its keep-alive timer would otherwise throw into the next
  session), its listeners removed (nothing it still receives reaches the world just reset) and its client inert
  (`on`/`off`/`removeListener` do nothing); the page's `bot` is cleared in the next task, once the in-game interface has
  unmounted — its components' cleanups read it (`bot.off`): cleared first, a cleanup threw and took the whole interface
  down, the server list blank (what the browser check found after a kick, 2026-12-11). What the left world still had in
  flight is dropped: a sound loaded after the leave (the client's sound system checks the world is still there; the
  renderer's, that its listener is), a section to mesh with no mesher worker (the renderer: both threw on FC2M2, where
  sounds and block changes keep coming). A late error or kick of a session already over (cancelled, left) is only
  logged: the menus stay. (A server row's Join took no focus on press: focusing selected its row, and the selected row
  above it — the first, selected as the list opens; once a server was joined, the client saved it there again, a second
  row showing its address — lost its line of actions, so the row moved up under the pointer and the click was lost: the
  browser check's rejoin after a disconnect, 2026-12-11. The game's multiplayer screen since has no Join on its rows, no
  line of actions and saves no server joined: "The multiplayer screen".) Timeouts: the game's read timeout (30 s without
  any data, decided a second later so messages a stalled page queued come first) and a server's keep-alive missing for
  45 s (it was 240 s: a dead connection stayed on screen for 4 minutes; its end is the game's "Délai de connexion
  expiré", not an error the client reports); a hidden or covered tab keeps its connection by default (Stay Connected In
  Background on: the client's silent sound keeps the browser from slowing the tab's timers; server connections only, not
  single player's). A server's packet may be up to 8 MiB uncompressed, the game's limit (the client dropped those over 2
  MiB). No "Loading world chunks" toast by default (Options > Client Settings... > Loading Messages).
- **The connection's own packets** as the game's (`src-patches/00NN-connection-and-settings-packets.patch`, 2026-12-11,
  read in the 26.3 client and server jars: ClientHandshakePacketListenerImpl.handleLoginFinished,
  Options.buildPlayerInformation, ClientPacketListener's clientLoaded and notifyPlayerLoaded, LocalPlayer.tick,
  ServerGamePacketListenerImpl's client load timer; the client's `src/clientInformation.ts` and `src/playerLoaded.ts`,
  the dependency patches of mineflayer, minecraft-protocol, minecraft-renderer, mcraft-fun-mineflayer and Space Squid
  — @zardoy/flying-squid). The login's
  configuration phase opens with the game's
  brand (`vanilla`), then its client information from the player's options: language (`fr_fr`), render distance, Chat
  and Colors, the skin parts shown, main hand, text filtering (off: an account's, which this client's players have
  not), Allow Server Listings and Particles. It carried minecraft-protocol's defaults (`en_us`, 10 chunks, every chat
  message, all particles…) and mineflayer sent the brand and the player's values again at the play phase's login, its
  language `en_US`: neither is sent in play now, nor again when a server configures the connection anew; in play the
  client information goes at each change of one of those options (the game's Options.broadcastOptions). Before 1.20.2,
  which has no configuration phase, both go at the login as the game then sent them. Space Squid — the browser's own
  world and its Open to LAN guests — keeps the configuration phase's client information for the player, as the game's
  server does (its dependency patch: the view distance it sends each player the chunks of, else the world's own; it read
  only play's, and a LAN guest that sends it only in the configuration got no chunk past the first square around its
  spawn). **`player_loaded`** (from 1.21.4) is sent
  when the level loading screen closes — after the world's login and after every respawn (death, portal, dimension
  change), as the game's ClientPacketListener does — instead of at the first health packet, before any terrain was
  there. The server ignores the player's moves, actions and attacks until it comes and nothing hurts them, at most 60
  ticks after the login or the respawn (its own fallback: the player is not left invulnerable longer than with the
  game, and no longer vulnerable on a loading screen). Until then the player does not tick, as the game's local
  player: its physics are held (mineflayer's `physicsEnabled`, given back at the close, or 31 s after the login or
  the respawn whatever the screens do — the game's tracker timeout) and it sends no input, look or position
  (LocalPlayer.sendChanges returns until the client has loaded: mineflayer's physics reads the client's
  `bot.clientLoaded`, its dependency patch); a teleport's answer still goes, from the packet handler, and so does
  `tick_end`, which the game's Minecraft.tick sends whatever the player. The client's single-player loading screen no
  longer shows its English "No progress for N s" line and its Reconnect (the game has none): a stall is told in the
  console. A session's connect options are dropped when it is cleaned up, so a status shown before the next connection
  (a private world's "Preparing spawn area") looks as it does before the first. **What a session leaves behind** is
  released when it ends, the page playing several without reloading: each world left stayed in memory for good — its
  renderer (light cache, meshes' buffers, textures), its view and the bot with its columns —, held by the renderer's
  entities' listeners on the page's resources manager (now bound to the renderer's abort signal,
  `bindAbortableEmitterListener`), its reactive subscriptions to the page's rendering config and player state (now
  ended with it, whoever subscribed: `untilDestroyed`, whose unsubscribe also forgets it for a caller that ends one
  earlier), its hands (HoldingBlock: their watch of the player's skin, sleeve and main hand — now disposed with the
  renderer), its debug overlay's 200 ms timer, the document renderer's resize listener, `window.world`, the render
  distance limit's subscription (each world's held the one before it), the client's watch of the options for the world
  view, the viewer connector of each bot (mcraft-fun-mineflayer, its own dependency patch: a stats timer every second
  and an exit hook), and the debug registries `window.debugEntityMetadata` (the player's own entity holds the bot) and
  `window.holdingBlock`. Before: the heap after a forced GC grew 4.4 MB a Disconnect / rejoin cycle (81.8, 87.0, 91.0,
  95.0 MB), the array buffers 14 MB more a cycle besides (the left worlds' light caches and meshes), one more world
  renderer, view and bot alive each session. Measured 2026-12-11 on the final build (dev server, SwiftShader): a LAN
  guest's page (a French browser in a browser-hosted world) left and joined again three times — no world renderer alive
  after them (`Runtime.queryObjects` of its prototype: 0), its heap after a forced GC 82.2, 84.8, 86.1, 91.0 MB; on the
  build before the hands' fix, a server's (two snapshots, the session before them and two Disconnect / rejoin cycles):
  every world renderer then still alive was held by its hands alone, and without them the reachable heap grows 1.5 MB a
  cycle, array buffers none (5.7 MB in both), half of it the engine's compiled code. What stays: the last bot or two until
  the next session (the client's camera controls, `controls.ts`, keep the last; V8's descriptor array shared by the
  page's event emitters keeps an accessor of mineflayer-mouse's with its bot), and each session's three.js WebGLRenderer
  object (its WebGL context lost and its GPU resources freed at its release, about 0.3 MB of the heap a session): the
  page's shared three.js resources — the Sprite geometry of every name tag, the cached entity textures — keep the
  dispose listeners each renderer adds to what it draws (three.js' WebGLGeometries and WebGLTextures), never removed.
  Also: a section dispatch queued before the leave no longer throws (a renderer destroyed meanwhile has no workers:
  "Cannot read properties of undefined (reading 'postMessage')" when leaving a world 2 s after it showed), the hurt
  animation's listener is registered once for the page (it was added again each session), and the server
  integration's connection is not kept past its end. Checked 2026-12-11 in a browser (dev server, SwiftShader, the
  packets read in the page) on a scratch vanilla 26.3 server, a French browser at render distance 5: configuration
  `custom_payload minecraft:brand "vanilla"`, then `settings {locale: fr_fr, viewDistance: 5, chatFlags: 0, chatColors:
  true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true, particleStatus: all}`, no
  settings or brand written in play; `player_loaded` once at the join, in the same task as the loading screen's close
  (a 10 ms poll of the screen saw it 0.6-0.8 s later: the page's main thread then busy drawing the game's interface),
  once after `/kill` and a respawn, at the terrain screen's close; no input, look or position written between the
  login or the respawn and `player_loaded` (a teleport's answer aside), 25 `tick_end` before it; a `/transfer` to a host
  Orthros does not reach: the game's "Échec de la connexion lors du transfert vers le serveur" with Orthros' reason and
  "Retour à la liste des serveurs", back to the list; a `/transfer` to the server's public name followed in the same
  page, TRANSFER intention, version 26.3; `lastConnectOptions` null after leaving; no page error. On a browser world
  opened to LAN (`tools/minecraft/check-lan.mjs`, its VIEW line): Space Squid's view of the guest 3 — its render
  distance, from its configuration phase; the host's 2 —, the guest sent 49 chunks, past the world's first 25.
- **The multiplayer screen** as the game's (`src-patches/0077-multiplayer-screen.patch`, 2026-12-11, read in the 26.1
  client jar: JoinMultiplayerScreen, ServerSelectionList, DirectJoinServerScreen, ManageServerScreen,
  ServerStatusPinger; `src/react/ServersList.tsx`, `ServersListProvider.tsx`, `AddServerOrConnect.tsx`,
  `serversList.module.css`, `src/api/mcStatusApi.ts`, a hook in `src/index.ts` and `src/errorLoadingScreenHelpers.ts`):
  its title ("Multijoueur"), the list between the header's and the footer's separators on the game's list background
  (rows 305 × 36), each server with its icon (its favicon, else the game's `unknown_server`), its name, its message of
  the day on two lines at most in its own colours and styles (the server's text component: `description` of Orthros'
  status), its player count (grey, the slash dark grey) and the game's status icon: five bars by the round trip (under
  150, 300, 600, 1000 ms) with "%s ms" under the pointer, the pinging animation and "Ping en cours..." while asked, the
  unreachable icon with "(aucune connexion)" and "Impossible de se connecter au serveur" in red; the names the server
  sent (its status' sample, "Joueur anonyme" for the hidden ones, "... et N de plus..." for the others) under the
  pointer over the count; the join arrow over the icon under the pointer (a click there joins; the player's own servers
  also get the move arrows, Shift+↑↓ too). Then "Recherche de parties sur votre réseau local" with its dots and the
  worlds opened to LAN ("Monde en réseau local", the host's "<player> - <world>", its code where the game shows the
  address). The game's buttons: Rejoindre, Connexion rapide, Nouveau serveur / Modifier, Supprimer, Actualiser (and F5),
  Retour — Rejoindre active with a server selected (none is as the screen opens; a double click or Enter joins too),
  Modifier and Supprimer for the player's own servers only. No proxy chip, Microsoft accounts, name field, quick-connect
  form, Save box, groups or join link (the client's own panel is gone; its proxy list's screen is left unreachable). On
  Orthros (`lockedServers` in the config: the gateway reaches no other server than the version's and its LAN worlds;
  ServersList.tsx `serversLocked`) the connection's proxy is the config's (this site) whatever an older release's proxy
  chip saved or a link's `?proxy=` names; a websocket address (`ws://`, `wss://`), which the browser would open itself
  without the gateway, is no address (Connexion rapide's Rejoindre stays inactive, the `?ip=` links' screens join none;
  a link's `?autoConnect` joins by itself only with the config's `allowAutoConnect`, which Orthros' `clientConfig`
  leaves off); Nouveau serveur stays inactive and says why under the pointer ("Depuis Orthros, seuls les serveurs de
  cette version et ses mondes ouverts au réseau local sont accessibles."), the player's own list — which only an older
  release could fill — is kept but not shown, and no server joined is saved (the game saves none: the client added the
  version's server again as a second row after each join, and the history of its quick-connect field). Connexion rapide
  is the game's screen (Adresse du serveur, the last one typed — the game's `lastMpIp`, kept however the screen closes
  —, Rejoindre once it is an address, Annuler): a LAN world's code or another version's server joins; any other host is
  refused by the gateway, and the disconnect screen shows its reason alone, in the page's language ("Ce serveur n'est
  pas accessible depuis Orthros : …"; a guest at a version for signed-in players only: "Connecte-toi à Orthros pour
  rejoindre ce serveur."), not the client's "Cannot open TCP connection [403]". Nouveau serveur and Modifier (outside
  Orthros) are the game's ManageServerScreen: Nom du serveur ("Serveur Minecraft" to begin with), Adresse du serveur (a
  saved version after it, `play.example.net:1.20.4`, which Modifier shows and so may change or clear), "Packs de
  ressources du serveur : Demander / Activés / Désactivés" (the entry's `resourcePackStatus`, which the server's
  resource packs' question reads: "Resource packs"), Terminé (with an address and a name), Annuler; a label wider than
  its button scrolls as the game's do. Supprimer asks the game's question ("Voulez-vous vraiment supprimer ce serveur
  ?", "« … » sera perdu pour toujours !"). The ping is the network's part of a status request's round trip, as the
  game's is its server's: Orthros' status answers with a `Server-Timing` of its own time (`status;dur=`), and
  `client-patch.js` takes it off the request's resource timing (first byte sent to first byte received, through the same
  front and link as the game's connection; the fetch's own time when the browser gives none); Actualiser asks again
  without a cache (the client's `cache: 'reload'`, Orthros' `?fresh`: answers at most 1 s old instead of 5), the passes
  after it with the cache again. Checked 2026-12-11 on the dev build (SwiftShader, FC2M2 live, a crafted status for the
  colours and names): the list, the bars' "2 ms", the names' tooltip, Add Server's reason, a LAN world's row, Direct
  Connection to example.com refused in French, Add / Edit / Delete with the lock off, then a join of FC2M2 (spawned);
  after the review, with an outside proxy saved in the profile: ws://, wss:// and wss: addresses not joinable while
  locked (joinable unlocked), lastMpIp kept on Escape, Done inactive without a name, Edit showing and clearing a saved
  version, FC2M2 joined through this site (the same join unlocked went to the saved proxy and failed: the run's only
  request outside the site).
- **A first join on a slow link** (`src-patches/0079-slow-link-startup.patch`, 2026-12-11: the client's
  `src/mcDataParts.ts`, `src/shims/minecraftData.ts`, `scripts/makeOptimizedMcData.mjs`,
  `scripts/genLargeDataAliases.ts`, `scripts/webpAtlases.mjs`, `rsbuild.config.ts`, `src/slowLinkStartup.ts`,
  `src/levelLoad.ts`, `src/index.ts`, `src/connect.ts`, `src/basicSounds.ts`, `src/sounds/musicSystem.ts`,
  `src/sounds/botSoundSystem.ts`, `src/voice/voiceChat.ts`, `src/mineflayer/mc-protocol.ts`; mc-assets' `atlasParser.js`
  in its dependency patch; Orthros' `tools/minecraft/brotli-copies.mjs`). The owner's link goes down to 85 KB/s: on it
  r5 reached the world later than r4 (r4 joined at 90 s; r5 at 123-138 s, then "Chargement du terrain..." stayed).
  Measured with a cold cache (a browser context each, CDP throttling at 85 KB/s and 100 ms as `check.mjs --net` does,
  SwiftShader, a dev release with the install's brotli copies, FC2M2 at 26.3), every request listed with its bytes: r5
  showed its title screen at 41.7 s (3.2 MB of scripts and styles) and the world at 128.7 s after an immediate Join,
  11.3 MB over HTTP before it — the client's game data for every version it speaks (one 2.4 MB chunk: the base64 of its
  deflate, which brotli cannot shrink), the title screen's music track streaming during the join (2 MB taken from it),
  the texture atlases only after the data (0.97 MB of PNG, and the atlas of the textures of versions before 1.13, unused
  at 26.x), the sound map; at 3.9 MB/s 3.6 s and 11.7 s (7.2 MB). What a join loads now, and when:
  - **The game data in parts** (`src/mcDataParts.ts`): minecraft-data is made newest version first (each type's newest
    version whole, every older one as its differences — upstream's `optimizeJson.ts`), so the data of a version is the
    part holding it and every newer one: part 0 the newest version alone (26.3, 287 KB on the wire), then 26.2-26.1
    (93 KB), 1.21.x-1.20.5 (202 KB), 1.20.4-1.17 (185 KB), 1.16.5-1.13 (89 KB), before (70 KB) — plain JSON files beside
    the page (`mc-data/<part>.<digest>.json`, named by their content, immutable), sent in brotli, whose window shares
    what versions have in common (all six 0.93 MB, against 2.4 MB). A join loads the parts of its version
    (`_LOAD_MC_DATA(version)`; a private world's 26.1 two, the single player's 1.21.4 three), each once, merged in order
    into the object the whole data was; a version read before its parts came (a caller that did not ask) has them
    fetched at once (a synchronous request, logged). The build checks it: the newest and oldest version of each part,
    restored from the parts (read back from their JSON), equal the whole data's. Upstream's one chunk stays for
    single-file builds. The data waits for the player's language (at most 5 s, as the title screen does): on a slow link
    they shared it and the title screen came later.
  - **A join's downloads first** (`src/slowLinkStartup.ts`): while a join loads (from Join to the world shown) no music
    track starts streaming, and a track whose file still takes more than 5 s to download at the pace it came (the title
    screen's: a few MB) stops as the join starts — on a fast link it is all there within a second and plays on, as in
    the game. The sound map (`sounds.js`, 99 KB) is loaded once the world shows (nothing plays before), unless the title
    screen's music did. The voice rooms' library (livekit, 120 KB on the wire) loads when a room is joined, no longer
    with the page.
  - **Ahead on the title screen**: once it has been up a second, the idle link brings, one file at a time and at low
    priority, what a server join loads first — the newest version's data, the mesher, the block models, the texture
    atlases, the font —, by the addresses the join uses (immutable: nothing comes twice); a Join stops it, the files
    already here are not asked for again. Each second a player spends there is a second less after Join (Join to spawn
    at 85 KB/s: 17.1 s right away, 9.6 s after 15 s there).
  - **Textures**: the atlases a join loads (mc-assets' blocks, block animations, items) as lossless WebP made by the
    build (`scripts/webpAtlases.mjs`, aliased for the PNG imports): 0.97 → 0.52 MB, every visible pixel checked equal
    (the colour under a fully transparent pixel is the encoder's: the atlases are drawn into canvases, whose
    premultiplied alpha makes it black, and sampled nearest); the atlas of older versions' textures is fetched only
    when a texture of the version is in it (mc-assets' `makeNewAtlas`).
  - **The terrain screen** closes by the game's rule (above, "Joining and leaving": `src/levelLoad.ts`), the camera's
    section counted once the renderer installed a mesh for it (its first one, as the game's compiled section; not the
    renderer's finished sections, which also wait for the meshes pending).
  - **A status ping** (a `ws://` entry of the servers list) speaks as the newest version, whose data any join loads:
    the preferred version's — upstream's `serversAutoVersionSelect` "auto", 1.19.4 — loaded three more parts (~0.5 MB
    on the wire) for nothing. A join without a version (Orthros' servers are listed with theirs, a LAN world's guest
    joins at its host's) still probes the server as the preferred version and loads its parts: a server with ViaVersion
    answers with that version, which the join then needs.
  - **Brotli copies of every file that compresses**: `tools/minecraft/brotli-copies.mjs`, shared by
    `install-engine.mjs` and `dev.sh serve` (which made none: a dev measurement saw the files raw), now also fonts
    (mojangles 72 → 18 KB), the single player's `.gamedata` (154 → 8 KB) and worldgen `.zip` (3.8 → 3.2 MB); made after
    every file of the release is in place (the vanilla assets and the panorama's faces included).
  - **The r6 patches before it** keep to this order (this patch fits them, being the last): the title screen's
    panorama starts once the join's data — the newest version's part — is in ("The title screen and the menus'
    backgrounds"), the creative inventory's tables are a chunk of their own loaded when its screen first opens, the
    armour trims' textures come when worn; what they read of the game data reads the parts the join loaded.
  Measured after (same conditions, 2026-12-11): at 85 KB/s with an immediate Join the title screen at 38.7 s (r5 41.7),
  the player in the world (spawned) at 58.5 s (r5 114.4; r4 joined at 90 s), the world shown at 71.8 s (r5 128.7),
  4.6 MB over HTTP before it (r5 11.3); at 3.9 MB/s 3.5 s, 10.5-11 s (r5 11.7) and 4.6 MB (r5 7.2); 26.1 (FC2M2
  through ViaBackwards: the private worlds' version) at 3.9 MB/s shown at 10.6 s; no request outside the site. With the
  whole of r6 (the 14 wave-3 patches, 2026-12-11, `check.mjs --net 85`, FC2M2 on 26.3): joined and spawned at 59.3 s,
  the world shown at 72.4 s, 4.3 MB over HTTP before it; what `index.html` loads before the title screen, its scripts
  and styles each brotli-compressed at quality 11, 2.93 MB (r5 2.96, this patch alone 2.84: the other packages add 82
  KB). Not
  done: (1) the scripts before the title screen (2.65 MB in brotli, 31 s at 85 KB/s) still hold the single player's
  code (Space Squid, deepslate, minecraft-worldgen: ~2 MB of the 10 MB before compression), which many modules import;
  splitting it out is a refactor of its own. (2) The terrain screen then still took 13 s at 85 KB/s (2.5-4 s at 3.9
  MB/s): the renderer's mesher came only once the world started — the next bullet, since
  `src-patches/00NN-first-terrain-meshing.patch`. Under CDP throttling the game's WebSocket got 20-30 KB/s meanwhile
  (the HTTP files 85): what depends on the chunks is measured pessimistically. `check.mjs` prints, per guest, when its
  world showed (SHOWN), the bytes its page took over HTTP until then (BYTES) and how long its terrain screen stayed
  after its world's start (TERRAIN: the client's "bot spawned" and "Loading terrain: <reason>" logs).
- **The terrain screen's renderer part** (`src-patches/00NN-first-terrain-meshing.patch`, 2026-12-11: the client's
  `src/core/mesherWorkerPreload.ts`, `src/index.ts`, `src/slowLinkStartup.ts`; the renderer's `lib/mesherWorkerPool.ts`,
  `lib/worldrendererCommon.ts` and `wasm-mesher/worker/mesherWasm.ts` in its dependency patch, its worker bundles rebuilt
  by the build). A first join profiled (a Chrome performance trace, and the page's own events: its HTTP requests, the
  game's WebSocket bytes, the renderer's worker messages; a cold browser context at 85 KB/s and at 3.9 MB/s, FC2M2 on
  26.3): of the 12.9 s from the player's spawn to the world shown at 85 KB/s, 11.3 s were the WASM mesher's worker
  script (`mesherWasm.js`, 5 MB, 416 KB in brotli) downloading — the renderer starts its workers when the world starts,
  at the first position, so that download shared the link with the first chunks —, while the join's "Loading mesher"
  step had checked `mesher.js`, the JavaScript mesher the renderer does not use (172 KB in brotli, for nothing). At 3.9
  MB/s, of 2.15 s, the worker's script ran 0.63 s, its WebAssembly took ~0.2 s more, the camera's column waited for the
  renderer's 200 ms batch of columns and, in the worker, behind every column received before it (17 ms each). The game
  has its renderer installed and running before a level loads; now:
  - the join loads the renderer's own mesher (its `rendererMesher` option: the WASM one by default) along with the game
    data, starts its workers (the mesher's own count) and connects once they answer: the renderer takes them
    (`mesherWorkerPool.ts`: a worker started ahead has had nothing but pings), so the world's first chunk finds them
    running; the title screen's loading ahead fetches that mesher too (not mesher.js);
  - the worker starts its WebAssembly as it starts (its data's `mesherData` waits for that same start), not when its
    data comes;
  - the column holding the camera skips the renderer's 200 ms batch (the columns pending are added with it, in their
    order), and the worker meshes it on its next turn rather than at its next poll (50 ms). The worker already meshed
    the nearest columns first (as the game's `SectionRenderDispatcher` sorts by distance); nothing else is reordered,
    so the farther columns keep their turn once the screen closes.
  What the first join loads before the world shows is 172 KB lighter (mesher.js; the WASM mesher was always loaded
  before it showed); the mesher's 416 KB come before the connection instead of after the spawn, so at 85 KB/s the
  world's start comes 3.6 s later and the screen closes 11 s sooner. Measured 2026-12-11 (one cold run each, dev
  server, SwiftShader capped at 4 cores, FC2M2 on 26.3, an immediate Join), before → after: at 85 KB/s from the camera's
  column received to the screen closing 11.8 → 0.53 s, from the spawn 12.0 → 0.79 s, the world shown 28.4 → 20.7 s
  after Join (the page polled, after the first frame); at 3.9 MB/s 1.9 → 0.9 s, 2.15 → 1.24 s, 4.9 → 3.9 s; the frame
  times after the join no worse (p50 133 → 83 ms and 200 → 150 ms under SwiftShader: the shared machine's noise); single
  player (`?sp=1`, Space Squid 1.21.4) took the started worker too and showed its world. That browser run had the
  camera column's batch skip, not yet the worker's early WebAssembly and next-turn meshing: those two were checked in
  Node only, the built `mesherWasm.js` driven as the renderer drives it (a 26.3 column meshed, no error, the binary
  fetched at the worker's start rather than at its data; with the renderer's messages sent at once, its data waits for
  that start). The screen closes, as the game's rule says (`src/levelLoad.ts`), with the camera's column meshed alone if
  its neighbours have not come yet: they are meshed as they come. Not done: the first frame after the screen is the
  renderer's own work (its shaders compiled, every section uploaded: 0.8 s under SwiftShader), not measured on a GPU;
  `lightOwnerWorker.js` (client light, 15 KB) still comes when the world starts (it does not hold the first mesh).
- **The player's bars** — health, armour, food, air and a ridden animal's hearts — as the game draws them
  (`src-patches/0036-hud-bars.patch`, 2026-12-11: the client's `src/react/hudBarsLayout.ts`, a port of 26.1's
  `Gui.renderPlayerHealth`, `renderHearts`, `renderArmor`, `renderFood`, `renderAirBubbles` and `renderVehicleHealth`,
  with its vitest; `hudBarsState.ts`, what they read, watched from the bot's creation — its listeners added once
  mineflayer's plugins are (`inject_allowed`: `bot.inventory` does not exist before, and a listener of
  `mineflayerBotCreated` that throws stops the connection), never throwing into a packet handler; `HudIcons.tsx` draws
  each icon). The sprites are the game's `gui/sprites/hud/` (mc-assets' latest, inlined; each one a CSS variable a
  resource pack replaces, as 1.20.2+ packs name them) instead of the 1.19 `icons.png` sheet. Hearts: one container per
  two points of the `max_health` attribute with its modifiers (health boost), then the golden absorption hearts
  (`player_absorption`), in rows of 10 going up, closer as rows add up (`max(10 - (rows - 2), 3)` px); poisoned,
  withered (the absorbing ones too) or frozen hearts (`ticks_frozen` ≥ 140) in the game's order; the effects read by
  name (they were legacy numbers, off by one: those colours never showed); hardcore hearts from the level's flag,
  `bot.game.hardcore` (mineflayer's `game.js` read it from every respawn packet, which has none from 1.20.5, and from
  the wrong bit of the game mode before 1.16: its dependency patch takes it from the login only, kept across respawns as
  the game keeps it — the death screen's hardcore variant reads it too); a loss blinks 20 ticks, a gain 10, the hearts
  lost drawn white until the health settles a second later; regeneration's wave and the shake at 4 points or less.
  Armour from the `armor` attribute (the pieces' own points, copper's included, for a server that sends none: single
  player in the browser), hidden at 0, above the hearts' last row. Food green under Hunger, shaking only when saturation
  is 0, once every `food × 3 + 1` ticks. Air from the entity data's ticks (300), shown with the eyes in water or while
  it refills: full, popping and empty bubbles, each pop heard (`ui.hud.bubble_pop`, louder and higher as they empty). A
  living animal ridden shows its hearts in the food's place, the bubbles above them. The shakes use `java.util.Random`
  seeded by the tick as the game does; the bars are drawn again only on the ticks where something moves; their icons
  have classes of their own (`hud-bar-icon`: the crosshair's `hud-icon` rule would draw them at its atlas' size). The
  player's own data is followed as the game's `LocalPlayer` holds it, from the packets for its id — entity data (an
  update holds only the fields that changed), effects, attributes —, not from mineflayer's entity: a respawn makes a new
  player (`ClientPacketListener.handleRespawn`) with no effects (the server sends again those still active) and, unless
  the packet's `copyMetadata` keeps them (`KEEP_ENTITY_DATA`, `KEEP_ATTRIBUTES`: a change of dimension keeps both, a
  death neither), the default entity data (full air, no absorption, not frozen) and the attributes' base values, where
  mineflayer keeps the dead player's on `bot.entity` (a respawn in the same dimension; the server does not resend data
  at its default) or starts a new entity (another dimension). Checked 2026-12-11 without a browser: the client tree's
  mineflayer (its patch included) and `hudBarsState.ts`, created as the client creates its bot, against a scratch
  vanilla 26.1.2 server (hardcore, flat, RCON), the bars laid out by `hudBarsLayout.ts` — hardcore hearts at join,
  health boost V and absorption II in 3 rows 9 px apart, armour 10 from the attribute (diamond chestplate, copper
  helmet) above them, poisoned hearts and the blink of a loss, withered absorbing hearts, green food under Hunger,
  regeneration's wave, frozen hearts in powder snow, the bubbles and their pops (0.5, 0.5, 0.5, 0.6, 0.7) under water; a
  death while under water, poisoned, absorbing, armoured and boosted (`copyMetadata` 0, mineflayer's `bot.entity` still
  at 194 air): full air and no bubbles, normal hearts without golden ones, 20 max health, no armour, still hardcore; a
  30-health horse's 15 hearts in place of the food; a change of dimension (`copyMetadata` 3) keeping the absorption
  given before, the effects given after it read: 18/18. In a browser the same day (the dev build, a guest joining that
  server, the bars read from the page and clipped): each icon a 9×9 box, its sprites drawn whole beside the crosshair's
  atlas, and every state above drawn as in the game (a death left to the check without a browser). The horse's jump bar
  in the XP bar's place is "Vehicles and mounts"', the choice of that bar "The bar above the hotbar".
- **The bar above the hotbar and the locator bar** (`src-patches/0068-contextual-bar.patch`, 2026-12-11; read in the
  26.3 client's classes with javap: `Hud.nextContextualInfoState`, `contextualbar/LocatorBar`, `ExperienceBar`,
  `ClientWaypointManager`, `TrackedWaypoint`, `WaypointStyle`, `ARGB.setBrightness`), where the client ignored the
  `tracked_waypoint` packets and always showed the experience bar. The slot over the hotbar is the game's choice: with
  waypoints tracked (1.21.6 and later: Paper and vanilla send the other players by default, gamerule `locator_bar`;
  ViaBackwards relays them to a 26.1 client), the locator bar — unless a mount's jump charges or cools down (its jump
  bar) or the experience changed less than 100 ticks ago (the experience bar, survival and adventure only; the first
  change after a join or a respawn does not count, as `LocalPlayer.setExperienceValues`) —; without, the jump bar on a
  mount that can jump, else the experience bar in survival and adventure, nothing in creative and spectator. The locator
  bar as the game draws it (`src/locatorBar.ts`, `src/react/LocatorBar.tsx`): its background
  (`hud/locator_bar_background`, nine-sliced to 182×5), the level over it in survival and adventure, then a 9×9 dot per
  waypoint within (−60°, 60°] of the camera's yaw, `yaw × 173 / 120` pixels off the centre, the farthest drawn first;
  the dot chosen by the waypoint's style and distance (`default_0` to `default_3` at 128 and 332 blocks, `bowtie` under
  64; an unknown style the missing texture), tinted with its colour — the packet's (a team's, `/waypoint modify …
  color`), else the hash of its UUID or id at 90 % brightness as the game computes it, the same colour on every client
  —, and the animated up or down arrow when it is off the screen (a point projected as
  `GameRenderer.projectPointToScreen`, a chunk or an angle on the horizon). A waypoint at a block is at its entity's
  eyes when that entity is loaded within 3 blocks of it; the camera is the game's (at the eyes, 4 blocks back in third
  person short of a block, turned round in front view, the field of view with its effects). Waypoints are kept for the
  connection (a new login starts empty; a respawn keeps them, the server untracks), an update moves a waypoint of the
  same kind only. The sprites come from mc-assets at build time (byte-identical to the 26.3 jar's), each replaceable by
  a resource pack; `disabledUiParts: ['locator-bar']` turns the bar off. The experience bar fills `(int)(progress ×
  183)` pixels and the level is the game's `#80FF20` (the client's was `#1EFA1E`). Unit test `locatorBar.test.ts` (the
  dot's place and span, the styles by distance, colours equal to the 26.3 client's own run under Java 25,
  track/update/untrack, the bar's choice). Checked in Chromium the same day (the dev build): as a 26.1 client of a
  scratch vanilla 26.1.2 server (RCON), pigs given `waypoint_transmit_range` put their dot on the expected pixel at
  camera yaws 0, 30, 45 and −10, none 75° off, red after `/waypoint modify … color red` (255, 85, 85), an up arrow over
  the one 40 blocks up; the first experience gain kept the locator bar, the next showed the experience bar for 5 s;
  level 2 over the locator bar in survival, none in creative; on a saddled horse the locator bar until Space charges a
  jump (the jump bar), back after; no waypoint left, the experience bar: 12/12, no page error. On FC2M2 (26.3, two Check
  guests, no command), the other guest's dot on the expected pixel for four camera yaws and following it as it walked
  (`track` then `update` of a `vec3i` waypoint), no page error.
- **Status effects** as the game shows them (`src-patches/0046-effects-hud.patch`, 2026-12-11; read in the 26.3 client's
  classes: `Hud.extractEffects`, `EffectsInInventory`, `MobEffectInstance.compareTo`, `MobEffectUtil.formatDuration`),
  where the client had a text list at the top left with its own boxes and times. At the top right, in the GUI's pixels,
  a 24x24 frame per effect (`hud/effect_background`; a beacon's or a conduit's effect, ambient, on
  `effect_background_ambient`) with its 18x18 icon: beneficial effects on the first row, harmful and neutral ones on the
  second, right to left in the game's order (ambient first, then infinite, then the longest; the effects' colours last).
  An icon blinks in its last 10 s by the game's alpha formula, redrawn at each tick then (not an ambient one); an effect
  the server sends without its show-icon flag has no icon there. Every effect up to 26.x has its icon
  (`effectsImages.ts`, from the pinned mc-assets): the seven of 1.20.5 and later (trial and raid omens, wind charged,
  weaving, oozing, infested, breath of the nautilus) were dropped and lit the client's error indicator. Beside the
  player's inventory (`inventory/InventoryEffects.tsx`, in the inventory overlay), the game's list: from the window's
  right + 2 and its top, 33 apart (squeezed into 132 past five), in the game's order, each a nine-sliced 32-high frame
  (`container/inventory/effect_background`, ambient too) — with 120 pixels of room as wide as its text needs (at most
  the room - 7), the icon, the name with its level II to X (`effect.minecraft.*`, `enchantment.level.*`, the player's
  language) in white and the time left in grey (00:45, 01:02:03, `effect.duration.infinite` ∞), a name cut short shown
  whole in a tooltip; with 32 to 119 pixels the icon alone, its name and time in a tooltip. While the inventory shows
  them the HUD does not (`Screen.showsActiveEffects`). The effects are kept from the server's packets
  (`src/react/mobEffects.ts`: `entity_effect` with its flags, `remove_entity_effect`) from the bot's creation on,
  counted down between the server's updates at the local player's tick rate (`set_ticking_state`: the server's when it
  is slower than 20 per second, 20 when it is frozen — the game never freezes a player —; the time shown is read at the
  server's rate, as `EffectsInInventory` does), and cleared at each respawn and login packet as the game makes a new
  player then — mineflayer's `bot.entity.effects` too, which its physics and digging read, so an effect a player died
  with no longer stays —; the server sends those kept right after (`PlayerList.respawn`, `ServerPlayer.teleport`).
  mineflayer leaves `bot.entity` out of `bot.entities` at a dimension change (its world switch) and the player's later
  packets go to another entity of the same id: the player's effects are then kept on `bot.entity` by `mobEffects.ts`,
  with mineflayer's `entityEffect` / `entityEffectEnd` events (the lightmap's night vision, the hearts) — the player's
  attributes and metadata still go to that other entity (a mineflayer fix for another change). Space Squid (the single
  player, `@zardoy/flying-squid` patch) does what the game's server does: the effects' flags of each version (the icon
  shown; a boolean in the byte of 1.9 to 1.20.4 was the ambient bit, `flags` of 1.20.5+ was left empty, so no icon
  showed), the active effects sent again after a change of world, none left after death. In creative the creative
  inventory shows them beside its window as the survival screen does ("The creative inventory"; the item list, JEI,
  which took that room, is off by default).
- **Sky and fog** as the game draws them (`src-patches/0013-sky-fog.patch`: the renderer's `lib/skyEnvironment.ts`,
  `three/skyboxRenderer.ts`, `three/shaders/vanillaFogGlsl.ts`, the client's `src/mineflayer/skyEnvironment.ts`): the
  fog is vanilla's two straight-line fades, the larger winning — the environmental fog over the spherical distance
  (0-1024 blocks in clear weather, closer in rain where the camera sees the sky, 10-96 in the Nether, -8 to 96 × the
  water vision under water, × 0.85 in swamps) and the render-distance band over the cylindrical distance, from rd −
  clamp(rd/10, 4, 64) to rd (rd the distance drawn: "Default options"), opaque at the world's edge — in the block
  shaders and, through three's fog chunks and one shared uniform, in every material with fog (entities, items,
  particles); the client fogged a smoothstep over 2.7 × the render distance. The sky: vanilla's sky disc (radius 512 at
  +16, faded into the fog colour from 0 to the render distance, distances from its vertices: the horizon gradient), the
  sunrise and sunset fan with the sun-facing fog tint, vanilla's 1500-try starfield (seed 10842, turning with the sun,
  getStarBrightness, gone in rain; the "Starfield" option honoured) and, last, the dark disc over what lies under the
  horizon when the eye is below it, all drawn before the terrain as the game's sky pass; the fog colour as the clear
  colour (biome fog colour × daylight, mixed toward the sky by the render distance, rain, void darkness under the
  world). The dimension comes from the server's `dimension_type` registry data (26.x `skybox`, `cardinal_light`,
  `has_fixed_time`, `minecraft:visual/*` attributes; `effects` and `fixed_time` before; the name for older servers): the
  Nether has no sky, its biome's fog colour and short fog; the End its box of `end_sky.png` (16 × 16 per face,
  0x282828); sun, moon, stars, clouds and sun shadows only in the overworld's sky. The biomes' sky, fog and water fog
  colours come from `bot.registry.biomes` (26.x attributes over the dimension's, `effects`, else vanilla's values by
  name and the sky from the biome's temperature — never minecraft-data's `color`, a map colour up to 1.21.1: servers
  before 1.16.2, the 1.12.2 client), sky and fog blended around the camera on the biome grid like the game's
  GaussianSampler (26.x; CubicSampler before), the water fog changing over 5 s before 26.x. Not done: the End's flashes.
  Lava, powder snow and blindness fogs and the water vision are "Camera overlays and effect fog"', rain and thunder
  "Weather"'. Checked 2026-12-10 on FC2M2 (26.1, ViaBackwards): its
  dimension types arrive with their 26.x attributes (the Nether `skybox: none`, fog 10-96; the End `#181318`), the
  overworld's are read (sky #78a7ff, fog #c0d8ff); at render distance 8 the terrain fades into the sky at 115-128
  blocks; sunrise, sunset, night stars, rain and a pale garden's grey sky drawn as the game does (screenshots, the
  renderer driven: time, weather and colours set in the page, nothing sent to the server); in the Nether's state no sun,
  moon, stars nor clouds and a dark red fog. The End's box was not seen (the guest died under the shot). After the
  review (same day): a guest standing still after the join got his savanna's sky (#6eb1ff, not the dimension's #78a7ff)
  when the columns around him arrived; a column next to the camera blends the biomes again, one three chunks away and a
  light update do not; with the eye below the horizon (forced) the dark disc covers the stars and the lower half of the
  sunrise glow.
  Since wave 4 (sky-fog-leftovers, 2026-12-11; read in the 26.3 client's `EnvironmentAttributeSystem`,
  `EnvironmentAttributeProbe`, `GaussianSampler`, `Timeline`, `KeyframeTrackSampler`, `EasingType`, the attribute
  modifiers, `SkyRenderer`, `FogRenderer`, `terrain.vsh` / `terrain.fsh`):
  - the biome colours are sampled at the camera every game tick, as `Camera.tick` does (the renderer's
    `worldView/biomeSkySampler.ts`, a 50 ms timer of the world view): sub-block moves, a column arriving by any path
    (the waiting spiral's too), a column leaving, `chunk_biomes` (`/fillbiome`) and a dimension change all show within a
    tick; the 216 cells are read again only when the camera enters another cell or a column under them changes (its
    object or its biome sections replaced), a tick otherwise only weighs them (7-15 µs); a cell whose column is not
    loaded counts as plains, as the client's empty chunks; the renderer draws between the last two samples over a tick
    (the probe's partial-tick lerp). On 26.x the water fog colour and the swamps' water fog distance are blended too,
    without the 5 s fade (an attribute like the others);
  - 26.x servers' environment attributes are evaluated as the client does (the renderer's `lib/environmentTimeline.ts`):
    the dimension type's `minecraft:visual/*` attributes, the biomes' at the camera, then the keyframes of its timelines
    — `timelines`, a tag of the `timeline` registry, resolved by the client's `src/mineflayer/skyEnvironment.ts` from
    the registry data and the tags packet — at the time of day (eases: linear, constant, the named ones and
    `cubic_bezier`, solved as `EasingType` does; modifiers override, multiply, add, subtract, minimum, maximum,
    alpha_blend, blend_to_gray), then the weather's layers: sky colour, fog colour, sunrise and sunset colour, star
    brightness, the sun's, moon's and stars' angles, cloud colour (its alpha the clouds' opacity), the fog distances
    (`fog_start/end_distance`, `sky_fog_end_distance`, `cloud_fog_end_distance`, the water fog's), in place of the pre-26
    formulas of the celestial angle (kept for servers before 26.x and for a timeline the client cannot resolve). The
    weather layers follow `Level.canHaveWeather` (sky light, no ceiling, not the End);
  - the sun and the moon are drawn in the sky pass (after the sky disc and the sunrise glow, before the stars and the
    dark disc, which now covers them; the terrain drawn after them), in vanilla's pose and quads (Y −90°, X by their
    angle, ±30 and ±20 blocks at 100, the moon's mirrored UVs), faded by the rain, with no fade at the horizon (vanilla
    has none); the dark disc is not drawn with the eyes under water (`shouldRenderDarkDisc`);
  - new sections fade in from the fog colour as `terrain.fsh` does (`mix(FogColor, color, chunkVisibility)`, the alpha
    kept, in the terrain pass), every vertex within 16 blocks of the camera spared and the full effect from 32
    (`terrain.vsh`), over Chunk Fade's time (0.75 s by default); before, the fading sections were see-through, drawn in a
    blended pass after the terrain (that pass, `three/sectionFadePass.ts` and ChunkMeshManager's branch for it, is now
    unused). The futuristic reveal keeps its look.
  - checked 2026-12-11 in the browser on a scratch vanilla 26.3 server (`/fillbiome`, `/time set`, `/tp` steps by RCON),
    the renderer's values against the server's `minecraft:day` timeline evaluated on its own by the check: sunset (tick
    12548), night (18050), sunrise (23549) and noon within 0.2/255 for the sky colour and the sunrise glow, 0.02° for the
    sun, 0 for the stars; the moon half a turn from the sun; a walk across a desert border (0.5-block steps) changed the
    sky by at most 2.1/255 a frame; teleported far away and standing still, the sky followed the arriving columns (10
    colours) to the blend recomputed from the client's world; a `/fillbiome` pale garden around the camera reached the
    sky's target in 0.4 s (RCON and polling included); the lightmap at night 0.24 and `#7A7AFF`. The fade's look itself
    was not caught on a screenshot (the new terrain had not arrived in the shot).
- **Light** (`src-patches/0014-lightmap.patch`, 2026-12-10): the renderer's own lighting (one grey level, max(block, sky
  capped by the time of day) through a curve) is replaced by vanilla's lightmap, `lib/lightmap.ts` of its patch: the 16
  × 16 colour table (block light level by sky light level) that `core/lightmap.fsh` of the 26.1 client computes, with
  the inputs its `LightmapRenderStateExtractor` gives it, read in the decompiled client (D099; 26.1 client.jar, SHA-1
  `191771837687b766537a8c4607cb6fad79c533a1`; its data files `dimension_type/*.json`, `timeline/day.json`, and
  `WeatherAttributes`, `EnvironmentAttributes`, `EndFlashState`, `GameRenderer`, identical in 26.3 but for syntax):
  block light × (1.4 + a flicker) tinted `#FFD88C` in the middle levels; sky light × the day timeline's factor and
  colour (1 and white by day, 0.24 and `#7A7AFF` at night, linear between ticks 11270-13140 and 22860-730), darkened
  toward 0.24 and `#7A7AFF` by rain (α 0.3125) and thunder (α 0.527, times the rain level); the dimension's ambient
  colour (`#0A0A0A`; Nether `#302821`, no sky light; End `#3F473F`, sky light `#AC60CD` only in its flashes: every 600
  ticks, 100-380 ticks of a half sine from a seeded Java random); night vision (`#999999`, flickering in its last 10 s)
  or conduit power's water vision; the Darkness effect's pulse (and its blend over 22 ticks); a boss bar's darkening; a
  lightning bolt's sky flash (sky factor 1); the Brightness option (`notGamma`, 0-100 %, 50 % by default). It is
  computed once per game tick on the CPU (256 entries, uploaded only when one changed) and shared as one 16 × 16 texture
  that the block shaders sample per vertex, linear filtering, as `terrain.vsh` does; entities, banners and the
  first-person hand and held item (at the camera's block, as vanilla's eye light) take its colour at their light levels;
  the vanilla table is checked in `lightmap.test.ts` of the patch (a port of the shader). Its inputs come from the
  client (`src/mineflayer/lightmapInputs.ts`: the dimension, `game_state_change` 1/2/7/8, `lightning_bolt` entities, the
  night vision, conduit power and Darkness effects, boss bars) through the renderer's player state; the option is
  Brightness in Options > Video Settings (vanilla's texts: Moody, Default, Bright), and the renderer's
  `darknessEffectScale` and `hideLightningFlashes` are Accessibility Settings' Darkness Pulsing and Hide Sky Flashes
  ("The Options screens"). The meshers
  (the Rust one and the JS one) give light levels lifted by 2 (`min(15, level + 2) / 15`, a floor of the old lighting
  baked into the Rust mesher, which is not rebuilt): the shaders undo it — levels 0 to 12 exact, 13 and 14 read as 15
  (one block from a torch shows white instead of vanilla's slightly warm light) —; entities read the exact levels (the
  renderer's light cache, no longer lifted). A section without light data is now filled with sky 15 (the time of day is
  the lightmap's, no longer the meshers'). Not yet lit by it: signs' text and heads, a held map ("Maps"); the vignette
  keeps its own estimate of the eye's light. The Vanilla preset's lack of colour grading ("Default options") keeps the
  renderer's 'warm' grade from tinting over it. Since wave 4 (sky-fog-leftovers, 2026-12-11) a 26.x dimension's light
  comes from its dimension type as the server sends it (`dimensionLightFromSky`): its `visual/ambient_light_color`,
  `sky_light_color`, `sky_light_factor`, `block_light_tint`, `night_vision_color`, the light tracks of its own timelines
  (the server's `minecraft:day`, no longer a copy of it in the renderer) and `Level.canHaveWeather` for the weather
  layers, so a datapack dimension is no longer lit as the overworld; the presets by name stay for servers before 26.x.
- **Weather** (`src-patches/0044-weather.patch`: the renderer's `lib/weather.ts`, `lib/biomeClimate.ts`,
  `modules/rain.ts`, the client's `src/mineflayer/weather.ts`, `src/sounds/weatherSounds.ts`; read in the 26.1 client's
  `WeatherEffectRenderer`, `WeatherAttributes`, `Biome`, `LightningBolt(Renderer)`, `ClientLevel`,
  `AtmosphericFogEnvironment`, `SkyRenderer`): the client's blue boxes falling everywhere are replaced by vanilla's
  columns — one quad per block column within the Weather Effect Radius (Options > Video Settings, 3-10, 10 by default)
  of the camera, turned toward it, from max(camera − radius, the column's height) to max(camera + radius, that height),
  `rain.png` or `snow.png` (mc-assets' copies, identical to 26.1's) scrolling at each column's own speed
  (java.util.Random seeded per column as the game does, checked against the game's classes), alpha 1 (snow 0.8) near the
  camera to half at the radius × the rain level, lit by the lightmap at the column's light. The column's height is the
  MOTION_BLOCKING heightmap the server sends with each chunk, updated on block changes as vanilla's Heightmap does
  (blocksMotion or a fluid: the 26.1 classification of every block state, from the game's own classes, as two name
  patterns over minecraft-data's collision boxes); single player in the browser (Space Squid sends a placeholder) and
  versions before 1.16 compute it from the blocks. What falls is the biome's at the camera's height (Biome.
  getPrecipitationAt: none without precipitation — deserts, savannas, badlands, the Nether, the End —, snow under 0.15,
  the temperature lowered above sea level + 17 with the game's simplex noise, the frozen oceans' warmer patches; the
  noises checked against the game's). The level is the server's (`rain_level_change` / `thunder_level_change`, 0.01 a
  tick; a server that sends only start / stop raining gets the same ramp on the client), reset with each new level
  (mineflayer's `rain.js` on a dimension change). Its layers, as 26.1's WeatherAttributes: the sky greyed (0.6 / 0.75 in
  rain, 0.24 / 0.94 in a storm), the fog colour × (0.5, 0.5, 0.6) / (0.25, 0.25, 0.3) and the sky it blends toward
  darkened by both, the sunrise glow's colour darkened, the stars and (1 − rain) the sun and the moon faded, the clouds
  greyed (0.24 / 0.5, 0.095 / 0.94); the lightmap had its layers already ("Light"). A lightning bolt flashes the sky
  (#CCCCFF at 0.22) with the lightmap's flash unless Hide Sky Flashes (Options > Accessibility Settings, vanilla's
  texts) is on; its shape (entity-models' bolt) is drawn from a seed, a new one at each of its 1-3 flashes, back faces
  culled as the game's lightning pipeline. Sounds (SoundSource.WEATHER, the sound system's positional path): a bolt's
  thunder (volume 10000: heard everywhere, pitch 0.8-1) and impact (2, pitch 0.5-0.7) when it appears; the rain as
  tickRainParticles plays it, from the same random sequence (about 99 × rain² tries a tick at radius 10): `weather.rain`
  0.2, or `weather.rain.above` 0.1 at pitch 0.5 above a roof. Space Squid (the browser's single player): vanilla's
  weather cycle (random durations, the doWeatherCycle rule), the levels' ramp and their packets, `/weather
  clear|rain|thunder [duration]` (it sent stop raining for rain), the weather told on joining and respawning in the
  overworld (its state saved in level.dat and read back, and lightning in a storm: "Single player survival", whose
  `weather.js` builds on this one). The splashes (rain, and smoke on lava, magma and lit campfires) are drawn by the
  particles (`weatherOutputs.splash`), under the Particles option as 26.3's `tickWeatherEffects` (Decreased halves the
  tries, Minimal makes none: "Particles"). Not done: a separate Weather volume (the sound categories), the
  End's flashes in the sky, vanilla's seeded jitter of the biome between cells (borders may differ by a column). Checked
  2026-12-11 on a scratch vanilla 26.1.2 server (its own world, commands by RCON; no live server), one browser: clear,
  no columns; `/weather rain` over plains, the server's level to 1, 429-440 rain columns, the fog colour from (0.68,
  0.80, 1.0) to (0.33, 0.37, 0.53), the sun gone, `weather.rain` played; `/weather thunder`, fog (0.15, 0.17, 0.24); a
  summoned bolt drawn 6 frames in 2 shapes (its second flash's seed), 8 frames of sky flash, thunder and impact played;
  a snowy taiga, 439 snow columns and no rain; on a desert's warm-ocean shore, 18 rain columns over the ocean's 20-29
  within the radius (the server's own biome test, by RCON) and none over the desert's; no request outside the site. That
  first run found the rain never ending after a clear: the light inputs' 1e-4 tolerance dropped the last step of the
  server's float ramp (6.7e-7 → 0); fixed and unit-tested (`src/mineflayer/weather.test.ts`), not run again in a
  browser.
- **Camera overlays and effect fog** (`src-patches/0045-camera-overlays.patch`, 2026-12-11: the client's `src/water.ts`,
  `src/spyglassScope.ts`, `src/react/CameraOverlays.tsx`, `src/mineflayer/playerEffects.ts`, the renderer's
  `three/cameraEnvironment.ts`; read in the 26.3 client: `FogRenderer` and its environments, `Camera.getFluidInCamera`,
  `EntityFluidInteraction`, `Hud.extractCameraOverlays`, `ScreenEffectRenderer`, `LevelExtractor`, `LocalPlayer`,
  `GameRenderer.renderLevel`, `MobEffectInstance.BlendState`). Every tick the client works out, as the game does, the
  eyes in water (under the fluid's camera height: a source under a solid block is full, else 8/9 or (8 − level)/9, full
  under the same fluid) and the camera's fluid — water at the camera, lava or powder snow at a point of its near plane
  (the camera taken at the eyes, in third person too) —, Blindness's remaining ticks, Darkness, Fire Resistance,
  Nausea's blend (150 ticks in, 20 out from 60 ticks before its end; blended in only when the server's packet asks) and
  the Nether portal's effect intensity (+0.0125 a tick inside one, −0.05 out of it; `block.portal.trigger` when it
  starts; kept across a respawn, as `ClientPacketListener.handleRespawn` hands it to the new player: a trip through a
  portal keeps its overlay and warp, with no second sound). The player's effects are kept once for the whole client
  (`playerEffects.ts`: the server's effect packets, cleared at a respawn, their remaining ticks and `BlendState` factors
  — Nausea, Darkness 22 ticks —, on a clock of their own), read by this module and by the lightmap's inputs (Darkness's
  blend, Night Vision). The renderer's fog follows the game's environments in their order: lava (#991A00; 0.25-1 block,
  0-5 with Fire Resistance, −8 to rd/2 for a spectator), powder snow (#9FBACC, 0-2), Blindness (black: lerp(min(1,
  ticks/20), rd, 5), from a quarter of it), Darkness (lerp(blend, rd, 15), from three quarters), water, the atmosphere
  (a boss bar's world fog caps it at 10-96); its colour darkened by the void darkness raised to Blindness's or
  Darkness's (squared, not in lava or powder snow) and by a boss bar (0.7, 0.6, 0.6), brightened toward its brightest
  channel by the water vision under water or by Night Vision without Darkness. The water vision is vanilla's (0.6 over
  100 ticks, 0.4 over 500 more, back 10 a tick out of the water, from 0 at a respawn), one clock kept by the client next
  to its eyes-in-water test (the player state's `waterVision`), which the renderer's water fog and the lightmap's
  conduit power both read: Water Breathing no longer gives full sight at once. No sky, sun, moon, stars nor sunrise glow
  in lava, powder snow, with Blindness or Darkness (the clear colour is the fog's); the clouds go when the cloud fog
  ends before them (water, lava, Blindness…). The Nether portal's and Nausea's warp turns the world's projection (not
  the hand's) as `GameRenderer` does: with i = max(portal, Nausea) × Distortion Effects², x scaled by 1 / (5 / (i² + 5)
  − 0.04 i)² around an axis turning 20° a tick in a portal, 7° with Nausea. The field of view narrows × lerp(FOV
  Effects, 1, 6/7) with the camera in water or lava. Overlays from the game's own textures (mc-assets, bundled: nothing
  fetched elsewhere), over the world and under the interface: the block the eyes are in (its model's particle texture at
  a tenth) and, in first person, the water (`underwater.png`, 4 tiles moving with the view, 0.1 × the light at the eyes)
  — both with the interface hidden too —; with the HUD, a spyglass looked through in first person (`spyglass_scope.png`
  growing from half to 1.125 of the short side, black around; field of view × 0.1, hand hidden, the mouse 8 times
  slower; `item.spyglass.use` and `stop_using`), a carved pumpkin worn (`pumpkinblur.png`), the frost of powder snow
  (`powder_snow_outline.png` at ticks_frozen / 140), the Nether portal's animated texture (alpha a⁴ × 0.8 + 0.2 below 1)
  or, below Distortion Effects 100 %, Nausea's green overlay (`nausea.png` added, scaled from 2 to 1). The vignette is
  vanilla's `vignette.png` and colour (grey by the eyes' darkness, not with the interface hidden), red near the world
  border through the player state's `borderWarning` (0-1, for the world border's own module to set). Options >
  Interface > First Person: Distortion Effects and Darkness Pulsing (vanilla's texts). Checked 2026-12-11 on a dev build
  against a scratch vanilla 26.1.2 server set over RCON (two runs of one guest; SwiftShader): Blindness gives a black
  fog 1.25-5 and no sky, Darkness a fog closing toward 11.25-15, Nausea blends in (0.51 after 4 s) with the warp turning
  and its green overlay at Distortion Effects 0, a portal's intensity reaches 0.45 in 2 s with its overlay at alpha
  0.23, lava with Fire Resistance a #991A00 fog at 0-5 and the field of view at 60°, water the brightened water fog and
  the underwater overlay, powder snow its fog at 0-2 and the frost at 0.46, stone at the eyes its texture, a carved
  pumpkin its blur, a spyglass the scope at 7° with the hand hidden (gone on release), a Wither (no AI) the darkened
  fog; the vignette's texture loads and turns red with a border warning; no page error, no outside request. After the
  review (2026-12-11, same set-up, two more runs): Darkness's blend reaches 1 within 2 s and Nausea's 0.35 after 3 s
  (the shared tracker; its first clock, a plain 50 ms timer, lost ticks on the busy page: 0.77), the water vision 0.48
  after about 4 s in water with the water fog ending at 96 × it, and a survival trip through a Nether portal keeps the
  intensity at 1 through the dimension change (the overlay full on arrival, `block.portal.trigger` played once). Not
  done: the camera's fluid and the in-wall test at the eyes in third person (not at the pulled-back camera); camera
  overlays of other equippable items (only the carved pumpkin's, the one texture bundled); open containers closed in a
  portal; Space Squid sets no ticks_frozen (no frost in single player). The world border's warning factor is "The world
  border and what the player bumps into"', frozen hearts "The player's bars"'; `block.portal.trigger` is played here
  only.
- **Liquids and block tints** (`src-patches/0022-mesher-liquids-tints.patch`: both meshers — the JS one and the
  WebAssembly one's JS half — from one module each, the renderer's `src/mesher-shared/liquidGeometry.ts` and
  `blockColors.ts`, as vanilla 26.1 builds them, read from its own classes): water and lava have vanilla's corner
  heights (weighted average of the neighbours, a falling or source block 8/9), the still texture on a level surface and
  the flowing one turned along the flow elsewhere (FlowingFluid.getFlow), the flowing texture's upper half on the sides
  (water's overlay against glass, ice, slime, honey, copper grates, leaves), faces hidden by the neighbour's shape or a
  waterlogged block's own, back faces where vanilla has them, flat light (the cell and the one above) and vanilla's
  shading — the mesher was faster for it (a section, JS mesher: ocean 96 → 34 ms, river 14 → 11 ms, forest 31 → 31 ms;
  the WebAssembly path's JS half: ocean 22 → 11 ms, forest 21 → 21 ms, measured 2026-12-10 in Node on synthetic worlds).
  Tints follow vanilla's BlockColors: grass, foliage, dry foliage (leaf litter) and water (water cauldrons too) by
  biome, spruce/birch leaves, lily pad, stems by age, attached stems and redstone constant, anything else white (lava
  and powder snow cauldrons, cherry, azalea and pale oak leaves were green), blended over the 5x5 columns around the
  block with vanilla's integer arithmetic, swamp grass by vanilla's noise (checked against the game's own class), dark
  forest grass by its modifier. Each biome's colours come from the server's registry (its `registry_data`, which the
  world view hands the meshers at the start: `biomeRegistry`; their ids are the server's — FC2M2's 26.3 has two biomes
  more than the client's 26.1, dappled_forest and sulfur_caves, and every biome after them had the wrong id in the
  meshers, so the wrong colours), else from `biomeColorTable.ts`, generated once from 26.1's colormaps and biomes and
  26.3's biomes by `tools/minecraft/biome-colors.mjs` (Mojang's jars checked against `lock.json` `biomeColors`; the
  table's SHA-256 recorded there; nothing fetched by a player). The releases before 1.18 (minecraft-data's lists, no
  registry before 1.16.2) name 37 biomes 26.1 does not have: each takes the colours, overrides and grass modifier of the
  biome that replaced it (swamp_hills a swamp's noise, badlands_plateau the badlands' grass, deep_warm_ocean warm
  water…) with its own climate. The single player (flying-squid, also at a p2p host) generates with minecraft-data's ids
  whatever registry it sends (its 1.21.4 one misses pale_garden: every later id would move), so there the meshers keep
  minecraft-data's list (`WorldView.biomesByServerRegistry`, set by the client's `src/index.ts`), and the sky and fog
  read each biome of that list by its name in the registry the server sent (a warm ocean had a warped forest's purple
  fog, a swamp a taiga's water). Not done: vanilla's
  seeded jitter of a block's biome between 4x4x4 cells (BiomeManager; the seed is not sent to the meshers: blended
  borders follow the cells' grid), and the flowing textures stay at 16x16 in the atlas (vanilla keeps them 32x32: the
  flowing faces show 8 texels per block where the game shows 16).
- **Entity models** (`src-patches/0020-entity-models.patch`, 2026-12-10). The client's renderer (minecraft-renderer
  0.1.157) had no model for most mobs and objects added since 1.17: a magenta box labelled with the entity's name, or
  nothing; every boat looked like an oak boat, chest boats had no chest, minecarts carried no block, paintings were
  magenta boxes. Now, in the renderer (its patch, `vanillaModel.ts`, `vanillaEntities.ts`, `specialEntities.ts`):
  - **The game's own models**, read from its client jar by `tools/minecraft/entity-models.mjs` (with
    `DumpModelLayers.java`: the game's model layers and keyframe animations by reflection, the jar, its version JSON and
    its libraries from Mojang's servers, their SHA-1 checked; the jar's and the version JSON's in `lock.json`
    `client.entityModels`) at each build of the client (`lib.sh` `mc_entity_models`, from `build.sh` and `dev.sh build`:
    Java 25 on the build's machine, ~5 s, the downloads and the output kept in the builds' cache) into the tree's
    `generated/vanillaModels.json` (137 KB with the mobs' variant and baby models of "Mob variants" below, the same
    bytes at each run, checked against `client.entityModels.output`'s
    SHA-256: the renderer's patch is written against it), which the client's bundler (`rsbuildSharedConfig.ts`, a module
    replacement) and `renderer-workers.mjs` (a copy in its sources' stage) put in place of the renderer's
    `src/three/entity/vanillaModels.json`: nothing read from Mojang's jar is in Git, as for the game's other files. Each
    layer's parts (their pose) and boxes (box texture coordinates) as the game defines them, baked into polygons the way
    the game bakes them — the tool checks that baking against the game's own polygons for every box —, drawn in the
    frame the game's renderer puts them in, with the game's textures (the client's `textures/entity/`, the same files as
    the jar's: 795 of 795 compared). They move as the game's `setupAnim` moves them: the game's walk and swim keyframe
    animations from the distance walked, the head's turn, the breeze's idle, the happy ghast's tentacles, the end
    crystal's spin and bob, the wind charge's turn, the raft's paddles. Drawn so: the armadillo (in its shell while
    scared), the breeze (its wind, its eyes at full brightness), the creaking (its eyes while active), the copper golem
    (texture and eyes by oxidation), the happy ghast (its harness by colour, its ropes while it holds a lead), the
    nautilus and the zombie nautilus (the warm variant's corals), the camel and the camel husk (their saddle; the
    renderer's own camel model was turned a quarter), the end crystal (its base, its beam to its target), the wind
    charges, the bamboo raft and chest raft, the chest of chest boats.
  - **Older models with the right texture**: the bogged (the stray's model, its overlay), the parched (the skeleton's),
    the illusioner (the vindicator's), the giant (the zombie's, six times as large); the mannequin is drawn as a player
    (its profile's skin: "Players' skins"); each boat in its wood's texture.
  - **Without a model of parts**, as the game's renderers draw them: paintings (their size and image from the server's
    `painting_variant` registry, kept from its `registry_data` by the client's `src/entities.ts` and given with each
    painting by `appViewer.ts`, else the game's list; from 1.19 to 1.20.6 an index into the game's built-in registry, in
    its order; unknown — no metadata, an entry the game lacks —: a bare board of one block; the images and their back in
    the release's `textures/painting/`; centred and turned on their wall as the game places them), the block a minecart
    carries (its custom display block at its offset — `custom_display_block` from 1.21.5, `display_block` while
    `custom_display` is set before —, else its kind's: chest, furnace lit while it has fuel, hopper, TNT, spawner,
    command block; sunk into the cart as `AbstractMinecartRenderer` draws it, its centre 0.375 + 0.75·offset/16 above
    the entity — the renderer's own cart model is 1/16 lower than the game's, so the block shows 1/16 more above its
    rim), display entities (block and item displays: their item or block, display context — an item in the ground
    context at half its size, as a dropped item —, transformation, billboard turned as `DisplayRenderer` turns it:
    vertical the camera's yaw and the entity's pitch, horizontal the entity's yaw and the camera's pitch, center the
    camera's), the ominous item spawner's item, lightning bolts (the game's jagged bolt, its four layers). Where those
    are: mineflayer predicted every entity but players to fall between the server's packets, so a display, a painting or
    an item summoned above the ground was drawn on the ground; the client (`src/entities.ts`) no longer predicts what
    the game's own client never moves (displays, paintings and item frames, markers, interactions, the ominous item
    spawner, area effect clouds, evoker fangs, lightning), the wind charges (flown like the fireballs) and anything with
    NoGravity.
  - An entity still without a model (none of 26.1's living ones): a dim box of its size, without a label.
  - **Checked** 2026-12-10 against a scratch vanilla 26.1 server (offline, flat, entities summoned by RCON) in headless
  Chromium (SwiftShader), a screenshot of each group: each entity above drawn and facing its yaw (boats and the
  armadillo also seen from above), among them the armadillo in its shell, the warm zombie nautilus, the happy ghast in a
  red harness, the saddled camel, the crystal's beam, paintings of four sizes on a wall, chest boats of two woods and
  both rafts, four block minecarts and one with a custom block, block and item displays (a transformation, a billboard,
  three display contexts), a lightning bolt; no page error. After the review (same server, built with the models
  generated at the build): the chest, hopper and TNT minecarts' blocks sunk into the cart, the custom diamond block at
  offset 8; the ominous item spawner's diamond and an item display's apple in the ground context the size of dropped
  ones; vertical, horizontal and center billboards as the game turns them (each also checked against the game's formula
  for 200 random yaws and pitches, in Node); paintings, a block display and a NoGravity item at their summoned height
  (they were on the ground); the bundles hold the generated models (page and `threeWorker.js`). Not seen in a browser:
  paintings and custom minecart blocks of 1.19–1.21.4 (checked in Node), the creaking's eyes once active, the ghast's
  ropes, the multi-threaded renderer (its worker bundle is built from the same sources). Not done: items held by the
  game's models (the copper golem's), the bogged's mushrooms and the parched's outer layer (their older models),
  the animations the server starts by an event (since done: "Keyframe animations"); paintings keep a 0.5 × 0.5 hit
  box. The newest mobs are targeted and hit as the game's ("Targeting and reach").
- **Mob variants, babies and their cues** (`src-patches/0040-mob-variants.patch`, 2026-12-11): every cat, wolf, cow,
  sheep, villager, horse or llama looked the same, babies were the adults at half size, no eye glowed in the dark.
  Now, as the game's renderers draw them (their classes read with `javap` in 26.3's client, which is not obfuscated):
  - **What the metadata does not say** comes from the client (`src/mobVariants.ts`, one field `mobLook` added to each
    entity `appViewer.ts` sends the renderer): the cat, wolf, frog, pig, cow and chicken variants are the server's
    synchronised registries (kept from its `registry_data`, in its order, with each entry's `asset_id`,
    `baby_asset_id`, `model` and the wolf's wild, tame and angry assets; before them, or from a server that sends none,
    26.1's own entries); a variant equal to its default is never sent (the game's synched data: a black cat, a pale
    wolf, the others temperate — a red collar likewise); a wolf or a bee is angry while its `anger_end_time` is ahead
    of the world's time; a piglin or hoglin shakes outside a dimension whose `piglins_zombify` is false (the server's
    dimension types as `src/mineflayer/skyEnvironment.ts` keeps them, `bot.game.dimensionTypes`).
  - **Textures and layers** (the renderer's `mobLook.ts`, `mobTextures.ts`): the game draws a collar, horse markings, a
    villager's biome, profession and level, a tropical fish's pattern… as more copies of the model; here they are
    composed into one texture (an OffscreenCanvas, each layer cut out below 0.1 alpha and coloured by its dye — the
    game's `DyeColor` colours, a sheep's wool at three quarters, white `0xE6E6E6`), shared by every entity of the same
    look and freed with the last (a material's previous texture released only once the next is on it). Cats (11
    variants, a dyed collar while tame), wolves (9 variants, tame, angry, a dyed collar), sheep (wool dyed, gone when
    sheared, its undercoat coloured, jeb_'s rainbow redrawn each frame — `ColorLerper`, 25 ticks a dye), villagers and
    zombie villagers (biome, profession, level badge; a profession's hat over the biome's hidden as
    `VillagerProfessionLayer` hides it — a villager's: a zombie villager's biomes have no hat), horses (7 coats, 4
    markings), llamas and trader llamas (4 variants, the carpet's colour or the trader's blanket, the chests only while
    carried — donkeys' and mules' too), foxes (red, snow, asleep), rabbits (6 kinds, Toast, the killer rabbit), frogs,
    axolotls, parrots, pandas (the gene shown: a recessive one only when both are), mooshrooms (red, brown, and their
    three mushroom blocks placed as `MushroomCowMushroomLayer` places them), bees (angry, with nectar), striders (cold),
    tropical fishes (two shapes, 12 patterns, two dyes), salmons (three sizes), the wither (invulnerable while it grows,
    blinking).
  - **The game's own models** (`mobModels.ts`, from the same `vanillaModels.json` as "Entity models", its models list
    extended): the cows (temperate, and the cold and warm cows of their own shape), the mooshroom, the pigs (the cold
    one woolly, a saddle when saddled), the chickens (the cold one's), the sheep (its wool grown over it) and the
    creeper — the renderer's own models of them were older than 26.1's —, and **every baby with a model of its own in
    26.1** (43 models: the farm animals, cats, wolves, foxes, rabbits, horses, llamas, villagers, zombies, piglins,
    bees…), at its own size (the game draws no baby at half size since 26.1; the others still are). Each moves as its
    game's model does: `QuadrupedModel` (head, legs), `ChickenModel` (legs, wings beating while it flies),
    `HumanoidModel` and the zombies' raised arms (higher when aggressive), `VillagerModel` (the head shaking while
    unhappy), the babies' own keyframe animations (armadillo, camel, fox, rabbit, axolotl, sniffer), the rarer ones by
    their parts' names. A mob is drawn again when it grows up or its variant changes its model (`Entities.update`). The
    humanoid babies (zombie, husk, drowned, zombie villager, piglin, zombified piglin) wear their armour as
    `HumanoidArmorLayer` draws it on a baby: its baby armour model set's layers (helmet, chestplate, leggings, boots —
    the zombies' set and the piglins'), moved with the baby's parts, in the armour's `humanoid_baby` texture (leather
    dyed — `dyed_color`, else its brown `0xA06540` — under its overlay), each piece only on its own slot; and hold their
    items as `ItemInHandLayer` does: in their main hand's arm (the left one when left-handed), from the hand
    (`translateToHand`, then −90° about X, 180° about Y and the baby's `(0, 1, −4.5)` pixels), the item model's
    third-person display (the default models': `block/block`, `item/handheld`, `item/handheld_rod`, `item/generated`;
    mirrored in the left hand).
  - **Cues**: the eyes that glow in the dark (spiders, cave spiders, endermen, phantoms, the dragon: light added at full
    brightness), blazes, magma cubes, vexes, allays and glow squids lit as at full block light (the light controller's
    `glow`: `getBlockLightLevel` 15), a charged creeper's and a half-dead wither's armour swirling (`EnergySwirlLayer`:
    added light at half its colour, the texture scrolling), shaking while freezing (140 ticks frozen) or turning into
    another mob (a zombie villager being cured, a zombie or husk drowning, a skeleton turning stray, a piglin or hoglin
    out of the Nether: `cos(⌊age⌋·3.25)·π·0.4°` on the body), upside down when named Dinnerbone or Grumm (a player: when
    its cape is shown; a mob's name tag kept above it at each frame), the arrows and bee stingers stuck in a player
    (`StuckInBodyLayer`: the game's arrow and stinger models, in a random body part and point of it drawn from its id).
  - **Checked** 2026-12-11 against a scratch vanilla 26.1.2 server (offline, flat, mobs summoned by RCON) in headless
    Chromium, two runs: the variants above (calico cat, ashen and spotted wolves, red, sheared blue and jeb_ sheep, a
    desert farmer and a snowy librarian, a brown horse with white field markings, a brown llama in a red carpet, a
    trader llama, a snow fox, Toast, a warm frog, a cyan axolotl, a green parrot, a brown panda, a brown mooshroom with
    its mushrooms, cold and warm cows, a cold pig and chicken, a tropical fish), a charged creeper's swirl, babies
    (cow, warm pig, red sheep, chick, wolf, cat, savanna villager, horse) in their own models, at night the spiders',
    enderman's and phantom's eyes, the blaze and magma cube lit, a cured zombie villager, a Dinnerbone pig, an arrow
    stuck in a mannequin; no page error, no request outside the site. After them (checked in Node on the renderer's
    code, not in those runs): the defaults of a variant or collar the server does not send (the second run drew a
    black kitten as a tabby, a red collar white), a Dinnerbone player's lift in its model's units (the mannequin was
    under the ground), arrows on the arms not stretched by skinview's scaled boxes. Not seen in a browser: the shaking
    (a motion), a jeb_ sheep's undercoat, stingers, the multi-threaded renderer (its worker bundle has the code).
    The review's fixes, a third run (same server): six humanoid babies in armour (iron, diamond, dyed leather, gold,
    chainmail, turtle, netherite, leather) holding a sword, an apple, a trident, a shovel, golden swords and a torch,
    beside an adult zombie in the same armour — the pieces fitted to the babies' models, the items in their hands —; a
    Dinnerbone zombie's name tag above it; a desert zombie butcher with its biome's head, a desert villager butcher
    without; no page error, no request outside the site. In Node: the textures' references (a look changed twice
    before it is drawn, the previous one kept until the next is on, all released with the entity), a chicken
    flapping only while its height drawn changes.
  - **Not done**: a baby's head items other than armour (pumpkins, heads, skulls: `CustomHeadLayer`), armour trims and
    the enchantment glint on a baby (an adult's worn heads and trims: "Held items and worn armour"), the drowned's
    trident pose and the 3D trident in its hand, the piglins' crossbow poses; an invisible baby's armour is hidden with
    it (the game still draws it); the rarer babies' own setupAnim (horses, bees, squids, dolphins, striders, piglins'
    poses: head and legs only); the cats' and wolves' sitting and lying poses, a sheep eating (event animations, not
    this change); the adult llama's carpet on its model rather than grown over it; adult rabbits on the renderer's older
    model (its older textures); horse saddles and armour, wolf armour (equipment layers); a jeb_ sheep's undercoat stays
    white; a glow squid stays lit while dark; the local player's own stuck arrows and flip in third person (its model is
    not updated from metadata). The renderer keeps a debug trace of each mob's look when the page sets
    `globalThis.mobLookTrace = new Map()`.
- **Entity details** (`src-patches/0051-entity-render-details.patch`, 2026-12-11; the client's
  `src/entityRenderDetails.ts`, the renderer's `three/entity/nameTags.ts`, `entityInvisibility.ts`, `entityFlames.ts`,
  `entityShadows.ts`, `entityTethers.ts`, `itemEntityLook.ts`, `three/entityOutline.ts`, hooks in `entities.ts` and
  `worldRendererThree.ts`; mineflayer's `entities.js` and `team.js`). What the game's entity renderers draw around a
  model, read from the 26.3 client jar (its classes are not obfuscated since 26.1: `javap` of `EntityRenderer`,
  `LivingEntityRenderer`, `FlameFeatureRenderer`, `ShadowFeatureRenderer`, `LeashFeatureRenderer`,
  `FishingHookRenderer`, `ItemEntityRenderer`, `EnderDragonRenderer`, the `entity_outline` post effect):
  - **Name tags** in the game's two passes: one seen through blocks (the text at 0x20 alpha over the 25 % black
    background), the opaque text over it with the depth test; a sneaking entity's in one dimmed pass behind blocks
    (`isDiscrete`), not past 32 blocks, none past 64; the size and height of the game's (0.025 a font pixel, its centre
    0.4 over the entity's height — a player's by its pose: 1.5 crouching). Who shows one: players; a mob's custom name
    when always shown or under the crosshair (the client gives the renderer the entity the mouse plugin picks,
    `lookingAtEntityId`); an armour stand's when shown; an invisible entity's not, but to a spectator or a team mate
    whose team sees friendly invisibles; the team's visibility rule as the game's (26.1 sends `hide_for_other_teams`:
    the renderer hid every name of such teams), F1 hiding a player's name outside a team. The name in the team's colour
    with its prefix and suffix (`PlayerTeam.formatNameForTeam`), made again when the team or its members change; a
    player's below-name line within 10 blocks (the objective shown below names: the score, 0 without one, then the
    objective's name). The local player's own name is never drawn. Text displays keep their own drawing.
  - **Invisible entities** (shared flag 0x20, armour stands' Invisible): the body's materials are not drawn — the
    objects stay, so held items, armour, an elytra and the name tag still are; translucent (0.15) to a spectator or a
    team mate that sees friendly invisibles; a cape and ears go with the body. (They hid every child of the model, held
    items with it.)
  - **Flames** on a burning entity (flag 0x01, not fire immune — `EntityType.fireImmune`: blaze, ghast, strider, wither…
    —, nor an item that resists fire): the blocks atlas' `fire_0`/`fire_1` quads of `FlameFeatureRenderer`, 1.4 × the
    width, layered up to the height in front of the entity, turned to the camera, full bright, animated with the fire
    blocks; on the local player's model in third person (the first-person overlay is the client's).
  - **Glowing outline** (flag 0x40: the Glowing effect, a spectral arrow's hit): the glowing meshes (armour and held
    items too, an invisible body too) drawn flat in the team's colour (white without one) into a mask without the depth
    test, then a band about two pixels wide on each side of the silhouette over the frame, before the hand — nothing in
    a frame where nothing glows.
  - **Shadows** (Options > Video Settings > Entity Shadows, `entityShadows`, on by default; the client's row
    `options.entityShadows`): the game's black disc (drawn in a canvas: no file) under each visible entity of its
    renderer's radius (a table read from the renderers' constructors: 0.5 a zombie, 0.7 a cow, 0.8 a spider, 1.5 a
    ghast, 0.15 an item at 0.75 strength, 0.25 × size a slime, none for an armour stand; babies half; a display's own),
    on the top faces of the full blocks under it (the renderer's camera collision cache keeps the full-block bits beside
    its solid ones: leaves and glass, not slabs or farmland), fainter with the depth under the feet, with the distance
    (none past 16 blocks) and in the dark (none at light 3 or less), as `EntityRenderer.extractShadow`; one mesh rebuilt
    each frame.
  - **Fishing lines** from the rod's hand to the bobber (its owner is the spawn packet's object data), 16 black segments
    sagging as the game's: a player's hand by its body's yaw, the local player's in first person from the tip of the rod
    as the client draws it. **Leads**: mineflayer took `attach_entity` (only leads since 1.9) for riding — a leashed cow
    became a passenger of its holder —; it now keeps `leashHolderId`; the lead is the game's two crossed strips of 24
    segments, brown in two shades, sagging, lit by the lightmap at both ends, from the mob's eyes 0.4 of its width ahead
    to a player's hand, a fence knot or another mob. **Guardian beams** to their `attack_target` (`guardian_beam.png`,
    the colour ramp and scroll of the 80 ticks of an attack, 60 for an elder). **The dragon's healing beam** from the
    nearest end crystal within 32 blocks of it (`EnderDragon.checkCrystals`, every half second). mineflayer also reads
    1.21.5+ teams' `flags` (friendly fire, see friendly invisibles: it read `friendlyFire`, absent).
  - **Dropped items** bob (`sin(age / 10 + offset) × 0.1 + 0.1` over their lowest point 1/16 above the ground) and turn
    (`age / 20 + offset`), a stack drawn as 1 to 5 copies (1, 2-16, 17-32, 33-48, 49+) placed by java.util.Random seeded
    with the item's id and damage as the game places them, made again when stacks merge.
  - Checked (2026-12-11) in a browser (SwiftShader) through the slot guard, dev server on 8376 and a scratch vanilla
    26.1.2 server (flat world, RCON): an invisible armour stand and an invisible zombie (armour and swords drawn, no
    body), a burning glowing zombie in a red team with a prefix (flames, red outline, `[R] Burny` in red), a villager's
    name through a stone wall, a pig's custom name only under the crosshair, the burning zombie's name dimmed while it
    sneaks (its flag set in the client), stacks of 1, 2, 17, 64 diamonds and 64 stone as 1, 2, 3, 5, 5 copies, shadows
    and the option turning them off and on, a cow on a fence knot and one on the player's lead, a guardian's beam (its
    target set in the client: a NoAI guardian), the fishing line from the rod's tip, flames on the player in third
    person, the dragon's beam from a crystal, a second player's red name with `20 PV` under it; no page error. One unit
    test (`src/entityNameTags.test.ts`: the name tag rules of teams, invisibility, sneaking and custom names). Not done:
    the vanilla leash offsets of the mobs that have their own (horses, boats…: the default eyes and 0.4 of the width),
    the eye heights not in the tethers' table (0.85 × the height), the below-name number format (1.20.3+) and
    `translate` parts in a prefix (the renderer's text drawing has no translations), the leash of a happy ghast's
    harness held taut, the rod's line while the hand swings.
- **Animations and poses** (`src-patches/0052-animations-poses.patch`, 2026-12-11). The renderer's mobs were stiff
  (two or four legs swinging, heads never turning, a killed mob gone at once) and players only walked, crouched and
  swung. Now they move as the game's models' `setupAnim` and its renderers' `setupRotations` move them, read in the
  game's 26.3 client (D099) and ported in the renderer's patch (`javaModelPose.ts`: the game's vocabulary, a part's
  offset and Z-Y-X rotation; `mobAnimation.ts`, `entityPoses.ts`, `animations.js`), on the renderer's own models: its
  OBJ models are the game's rendered frame (x to the right, y up, z backward), its Bedrock models the game's mirrored
  (a part is the bone at the game's part's place); each part is moved from the pose its geometry was made in to the
  game's, about the game's pivot (moved onto the renderer's older OBJ models where they differ).
  - **Players** (others, and one's own in third person; `HumanoidModel`, `AvatarRenderer`): the walk from the distance
    moved (the game's `WalkAnimationState`: it was a fixed swing), the head's pitch, crouching (the game's body tilt and
    2-pixel drop), riding, the swing (`setupAttackAnimation`), the arms' poses from the held items and the use in
    progress (the entity's living flags; one's own use session): bow, crossbow charging and held charged, shield,
    trident, spear, spyglass, goat horn, brush, any held item; swimming and crawling (the swim amount over 11 ticks, the
    body along the view under water, the strokes), elytra flight (the body along the view and turned toward the
    movement, the wings spread by `ElytraAnimationState`), sleeping (laid on the bed by its facing — the client reads
    the bed at `sleeping_pos`, `entityPoseEvents.ts` —, moved 1.52 toward its foot), riptide's spin; in a boat, the
    body along the boat and the head turned from it toward the view (`Boat.clampRotation`'s 105°; one's own head stayed
    straight); the cape follows the movement (`extractCapeState`). One's own off-hand item is on one's own entity (the
    server sends a player none of its own equipment and the client copied only the armour and the held item:
    `entityPoseEvents.ts` copies the off-hand slot), so a shield raised or a bow drawn in the off hand poses the arm,
    and the item is drawn.
  - **Mobs** (their models' `setupAnim`): the head toward its look on every mob whose model turns it (the head's turn
    was baked once at spawn, radians read as degrees: no more); spiders on eight legs; zombies (and husks, drowned,
    zombified piglins, zombie villagers) with their arms out, raised higher when aggressive, their swing; skeletons
    aiming their bow while aggressive, fighting with their arms without one; an enderman's arms and legs, its block
    (`CarriedBlockLayer`) and its open jaw while angry; the wings of chickens and parrots (flapping off the ground),
    bats, phantoms, vexes and allays; a bee's wings beating and its legs hanging back unless it rests on the ground,
    still (`BeeRenderer`) — the ground as each entity's last move says (its on-ground flag, which mineflayer keeps for
    the player only: `entityPoseEvents.ts` keeps it on the entity), else its rise or fall —; squid and ghast tentacles;
    a blaze's rods turning; wolves' and cats' tails and their sitting pose (tamable flag), parrots sitting; an iron
    golem's walk, attack (entity event 4) and flower (11, 34); a sheep grazing (10); an unhappy villager shaking its
    head; fish tails; a creeper swelling (its size and white flash, `CreeperRenderer`). A mob's swing (entity
    animation 0) made the player's own model swing: no more.
  - **Death** (`LivingEntityRenderer.setupRotations`): a living entity that dies is kept (the client's `appViewer.ts`)
    and tips over onto its side in 20 ticks (spiders, endermites and silverfish onto their back), red until the server
    removes it — after 20 ticks in the game; 2 s at most —; one's own model too in third person, until respawning. The
    poof as it goes is the particles'.
  - **Hurt** (`LivingEntityRenderer.getOverlayCoords`): a hit shows the game's red overlay (`OverlayTexture`: the
    texture 70 %, red 30 %) for `hurtTime`'s 10 ticks, then none, one's own model too in third person; a dying entity
    keeps it. Both are a tint of the model's light (`entityLightController.setTint`: 1.3, 0.7, 0.7, exact on green and
    blue). A hit drew the model pure red fading back over cloned materials, and left it red for good when the hits came
    faster than the fade (a burning skeleton, a player in a wall).
  - **Checked** 2026-12-11 against a scratch vanilla 26.1.2 server (offline, flat, RCON) in headless Chromium: player A
    in the browser watching player B (a protocol client driven by the check: standing, sneaking, drawing a bow, raising
    a shield in the off hand with a sword in the main hand, swimming under water, gliding with an elytra, asleep in a
    bed, killed, respawned) and mobs (a cow and a spider killed: on their side and on its back, red; a pig hit: red,
    back to its colours a second later; B hurt in a wall then not red while gliding and asleep; a skeleton aiming and
    zombies with their arms out at night, an iron golem attacking a zombie, a sitting cat, an enderman with its block,
    an ignited creeper swollen, a chicken, a sheep, a bat, a parrot, a phantom, a blaze), and its own model in third
    person drawing a bow: each as above, no page error. Then, on the same server: its own model in a boat in third
    person, the view turned 0.8 from the boat (the body along the boat, the head turned 0.8 with the view's pitch); a
    shield put in its off hand (on its entity, drawn in its left hand); a bee on the ground with `OnGround` set (wings
    and legs still) and a bee hovering still in the air (wings beating, legs back). Its cost in the page with 24 mobs
    walking around (the shared server's loaded CPU): 0.9 ms a frame — the mobs' rigs 0.7, the roots 0.14, the players'
    state 0.04 — of the entities' 1.5 ms. Not seen: crawling, riptide, the crossbow, trident, spear, spyglass, horn and
    brush poses, one's own shield raised (a right click with a sword in the main hand uses the sword: mineflayer-mouse
    takes any item that is not a block for usable, where the game falls back to the off hand), capes (no cape on the
    server), the multi-threaded renderer (its worker bundle is built from the same sources). Not done: a
    player's body turning behind its head (the renderer turns the whole model with the head), the game's keyframe
    animations of the frog, warden, sniffer, goat and armadillo-era mobs the renderer draws with its own models,
    illagers' arm poses (crossed arms, spells, crossbows), the drowned's trident and swimming, a witch drinking, foxes,
    pandas and polar bears' own poses, hoglins' and ravagers' attacks, the dragon; the overlay also reddens held items
    and armour, which the game draws without it.
- **Keyframe animations** (`src-patches/00NN-keyframe-animations.patch`, 2026-12-11: the renderer's
  `keyframeAnimations.ts`, `vanillaModel.ts`, `vanillaEntities.ts`, `mobModels.ts`, `mobLook.ts`, `entities.ts`; the
  client's `src/keyframeAnimations.ts`; a change of minecraft-protocol). The game animates its newer mobs with keyframe
  definitions (`AnimationDefinition`, `net.minecraft.client.animation.definitions`) played by `AnimationState`s its
  client entity starts and stops — from its entity events (`handleEntityEvent`), its synched data
  (`onSyncedDataUpdated`: a pose, a state) and its client tick —; only their walks were played, and the warden, frog,
  sniffer, bat and rabbit were the renderer's own stiff models. Now, read from 26.3's client:
  - **Every keyframe animation of the client** (74 in 26.3, every field of every class of the package) is written by
    `entity-models.mjs` (`DumpModelLayers.java --animations`) into `generated/vanillaAnimations.json` (145 KB, 16 KB in
    brotli), pinned by its SHA-256 in `lock.json` `client.entityModels.animations` beside the models', made with them by
    `lib.sh` `mc_entity_models`. It is a chunk of its own (`import()`, `rsbuildSharedConfig.ts` puts the generated file
    in the renderer's `./vanillaAnimations.json`), asked for once the world shows (the client's
    `src/keyframeAnimations.ts`: `loadVanillaAnimations` at `gameLoaded`), not with a join's first downloads: the walks
    that were in `vanillaModels.json` moved there too, so the first download carries less data than before
    (`vanillaModels.json` 13.4 KB in brotli before, 10.0 KB now with five more models). With this package's code (the
    renderer's, the client's, the protocol's) the first download's scripts are 0.4 KB larger in brotli over 2.83 MB
    (index −2.9 KB, the vendor chunk +3.3 KB: about 5 ms at 85 KB/s), against release r6. Until the animations are
    there (well under a second after the world shows), a model stands in its parts' rest pose. The tool checks what it writes against the game itself: each
    animation played by the game's own `KeyframeAnimation` (`--sample-animations`, on parts of the bones' names) at 12
    times through and past its length, and by the renderer's code on the written data: 53,784 numbers, the largest
    difference 0.0005 (the data's rounding to a ten-thousandth). It found that the game's part lookup gives `root` to
    the model's root (`ModelPart.createPartLookup`), not to a part of that name: the camel's walk bob and the baby
    axolotl's play-dead turn now move the whole model, as in the game.
  - **Each mob's client logic** (`keyframeAnimations.ts` `EntityAnimations`: the game's `AnimationState` — started at
    a tick, stopped, `startIfStopped`, `animateWhen`, `fastForward` — and the fields its entity keeps; run by
    `VanillaEntity` with the entity's own ticks, counted from when it appeared, its ticks caught up — at most 200 —
    before each event, metadata change and frame): the **warden** (emerging, digging, roaring and sniffing from its
    pose, its attack ending a roar (event 4), its sonic boom (62), its tendrils quivering (61) and its heart beating
    faster with its `client_anger_level`, its idle sway and walk; `WardenRenderer`'s glowing layers — bioluminescent,
    the two pulsating spots, the tendrils, the heart — drawn at full brightness with their alpha functions, a layer kind
    of their own), the **frog** (long jump, croak — its throat drawn only then —, tongue from its pose; its swim and its
    idle in water: the client tells whether it is in water, `inWater`; its variant's texture, "Mob variants"), the
    **sniffer** and its baby (happy, scenting, sniffing, digging, rising from its state; its search walk), the **bat**
    (flying, or hanging and turning its head), the **rabbit** — the adult now the game's model too, in the game's
    textures — and its baby (a hop at each jump, event 1; its head tilt every 9 to 11 s, unless it has no AI), the
    **camel**, the camel husk and the baby (sitting down, sat, standing up from `last_pose_change_tick` against the
    world's game time — the client gives the time with its metadata, `gameTime`: the server's last time and the ticks
    since —, its idle twitch every 4 to 6 s, its dash, its head thrown up by a dash's cooldown), the **breeze**
    (shooting, inhaling, sliding and sliding back, its long jump, its idle restarted at each pose), the **armadillo** and
    its baby (rolling up and out, peeking — event 64 —, hidden in its shell by its state and the ticks in it, as
    `shouldHideInShell`), the **creaking** (its attack, event 4; hit while its heart protects it, event 66; its death
    while torn down with its heart), the **copper golem** (its head spin every 10 to 12 s, its four chest interactions
    from its state, its walk and arms with an item; none without its AI), the **baby axolotl** (one state at a time:
    playing dead, swimming, walking, idle in or out of water, on the ground or not — the client tells whether it is in
    water, its on-ground flag is the move's —; its model plays its walk under water by its walk's state, as the game's
    does; the adult's animations are code, not keyframes). The client forwards the entity events these play
    (`src/keyframeAnimations.ts`: 1, 61, 62, 64, 66; 4 was already, `entityPoseEvents.ts`).
  - **minecraft-protocol read a VarLong as a VarInt** (32 bits): a negative long — 10 bytes — came as a few units, so a
    camel sitting since game time 22905 (`last_pose_change_tick` -22905) came as -6 and was drawn as sat for ages, never
    sitting down. Its patch now reads and writes the 64 bits (a number while it is a safe integer, else a bigint): the
    entity metadata's longs of every version, 26.x's clock updates.
  - **Checked** 2026-12-11: the tool's check above; in Node, each mob's entity fed the metadata and events the server
    sends (`offline/probe.ts` of the package's scratch folder: the states started and the parts posed as the game's at
    chosen ticks); with the client's minecraft-protocol on a scratch vanilla 26.3 server, a camel summoned sitting
    (its `last_pose_change_tick` read right after the fix) and an angered warden (its sniff, then attacks every 0.9 s,
    event 4, and its tendrils, 61); in headless Chromium on that server (one run): the animations' chunk asked for as the
    world showed, the eight mobs drawn with the game's models (the warden's glowing layers, a warm frog, a white-splotched
    rabbit), a camel summoned sitting since long ago sat, an armadillo hurt rolling up then peeking, a warden summoned with
    data (no dig cooldown, as the game) digging down, a breeze inhaling, jumping and shooting, a frog croaking and eating
    a slime with its tongue, a rabbit hopping and tilting its head, a bat flying, a copper golem's head spin; no page
    error, no outside request; with 20 animated mobs (breezes, camels, wardens, frogs, bats) the models' animation took
    1.8 ms a frame in SwiftShader on the shared server (0.09 ms a mob). Not seen in a browser: a camel sitting down and
    standing up (the run came before the VarLong fix; checked in Node), the warden's emerge, roar, attack and sonic boom
    (its roar comes with an anger the check did not build; its pose and events checked in Node), the sniffer's states,
    the creaking's, a resting bat, the copper golem's chest interactions, the baby axolotl (built after the run; checked
    in Node), Space Squid and 26.1. Not done: the warden's heartbeat sound (the game's client plays it itself), its
    digging and emerging particles and the breeze's ground and jump-trail particles, items held by the copper golem and
    the block on its antenna, the adult axolotl (its own code animations), a baby axolotl turning on the spot counts as
    still (the game counts its turns as moving), the creaking's eye flicker as it dies; the multi-threaded renderer
    loads no animations (Orthros offers the page's).
- **Maps** (`src-patches/0021-maps.patch`: the client's `src/mineflayer/maps.ts`, the renderer's `heldMap.ts`,
  `entities.ts`, `holdingBlock.ts`) work as in the game (`ClientPacketListener.handleMapItemData`, `MapRenderer`,
  `ItemInHandRenderer`, read in the 26.1 client, which is not obfuscated): the client kept only a map's first full image
  (its authors' mineflayer-item-map-downloader), so a new map stayed blank and none changed, without markers. Now every
  map packet's colour patch goes into the map's 128 × 128 colours and its decoration list replaces the map's; the map is
  drawn with the game's colour table (MapColor, 62 colours × 4 shades, checked against 26.1) and its decoration sprites
  (`textures/map/decorations`, mc-assets: 26.3's, the server's version), in the game's decoration type order (26.1's
  MapDecorationTypes: player … trial_chambers, the same order since 1.13 and in 1.8-1.12's packed type), each at half a
  pixel, turned by steps of 22.5°, a banner's name under it at most 25 pixels wide on a half-black background — a map
  with decorations at 4 canvas pixels per map pixel, else one; each image covers the map and 16 map pixels around it
  (`MAP_IMAGE_MARGIN`), as the game does not clip decorations or names to the map: a player off the map is marked on its
  edge, half over the paper's border, and a banner's name near an edge passes it, in the hand and in a frame alike; at
  most one image per map every 100 ms, as an ImageBitmap (handed to the renderer without waiting for it: an off-thread
  renderer replaced mid-call never answers), one texture per map shared by every mesh showing it, updated in place. An
  item frame shows the map without the decorations the game keeps off frames (player markers): its own image when they
  differ, 1/128 of a block in front of the frame (`ItemFrameRenderer`). Which items are maps: a map id component since
  1.20.5, the NBT's `map` from 1.13 (a filled map without it is held on its blank paper, framed as a plain item), the
  damage before 1.13 only. Held in first person, the map is on its paper (`map_background`,
  `map_background_checkerboard` once its data is known) in both hands when the main hand holds it and the off hand is
  empty, rising as the player looks down — drawn the same whichever the main hand —, else in one hand beside its arm
  (the hand on the left, the off hand or a left-handed player's main hand: its left arm, the map not mirrored; both arms
  made from the skin, hand.ts `createArmModel`), with the game's swing and switch; the 92-pixel image in a corner of the
  screen is gone. Map id 0 (a server's first map) was never shown in a frame, and the frame's model was drawn half a
  block off the wall, in front of its map: both fixed (the model and a framed item at the game's depth, for every item
  frame). The held map and its paper are drawn at full light, not darkened at night or in caves (the lightmap does not
  reach their material yet); a framed map keeps the frame's lighting. Checked 2026-12-10 on a local 26.1 vanilla server
  (a flat world): a new map filled and its partial updates applied, the player arrow, a named banner marker ("Base"),
  the frame's marker, a framed copy without the player arrow, both hands, one hand, the off hand, a map without data;
  then, on a local 26.1.2 vanilla server, the player's off-map marker whole on the held map's right edge, the held map's
  colours still over its paper's inner area, a framed map in front of its frame (a banner's name past an edge was not
  seen in the browser: the banner could not be marked in that run). Not done: maps in single player (Space Squid sends
  no map packets), the legacy hand renderer's held map.
- **Signs and banners** as the game draws and edits them (`src-patches/0050-signs-banners.patch`: the client's
  `src/blockEntities.ts`, `src/react/SignEditor.tsx`, `SignEditorProvider.tsx`, and its minecraft-renderer change —
  `sign-renderer/` with `fontWidths.ts`, `signTextureCache.ts`, `bannerRenderer.ts`, `chunkMeshManager.ts`, the meshers'
  `blockEntityMetadata.ts`; read in the 26.1 client's SignRenderer, HangingSignRenderer, AbstractSignEditScreen,
  SignBlock and BannerRenderer). A sign's text: both sides (the back turned half a turn, on standing and hanging signs;
  a wall sign's back is against its wall), each line cut where the game cuts it (90 font pixels, 60 on a hanging sign:
  before the last space, by the default font's advances read from the game's glyph sheets), in its dye's text colour
  darkened to 40 % without glow ink, with it the dye's own colour outlined in the darkened one (cream for black), at the
  sign's light (glow ink: full bright), a font pixel 1/96 of a block (a hanging sign's 0.9/64) around the game's text
  origin; its parts read by the chat's reader (`formatMessage`, given to the renderer: `setTextComponentReader`, name
  tags and text displays too, their plate measured from the text it draws) — translations in the player's language,
  keybinds, each part's colour —, bold as a second copy one pixel right, underline and strikethrough as the game's
  one-pixel bars (not in the glow outline: the game's Font#drawInBatch8xOutline outlines the glyphs only); its messages
  JSON strings before 1.21.5 (one that does not parse is plain text, as in the game), components since (a string then
  plain text, quotes and all — an entity's name and a text display's text the same since 1.20.3: "[Shop]" is drawn as
  written). A banner's patterns: 1.20.5+'s `patterns` (an id or an inline asset) and the older `Patterns` (codes; before
  1.13 the dye's damage value and `Base`), each layer the release's own `textures/entity/banner/<pattern>.png` tinted by
  its dye (at most 16; the cloth and its base colour are the block's model; a mask that failed to load is asked for
  again by a banner drawn 30 s later), on planes over the model's cloth — its front, and a standing banner's back (the
  plane had been behind the cloth, and of another size). A block entity changed in place — a sign written, dyed or
  glow-inked, a banner's patterns, a head — is drawn again at once (mineflayer's `blockEntityData`: its section meshed
  in full). The editor is the game's screen in GUI pixels (26.x's SignEditScreen / HangingSignEditScreen, read in the
  26.3 jar): its title (`sign.edit`, "Texte de la pancarte :"; `hanging_sign.edit` for a hanging sign), the sign drawn
  large in its wood around the text's origin 90 pixels down (a hanging sign's 125) — a standing sign with its post at
  the game's 3.9 scale, a hanging sign's board at 4.5, from the entity texture (the game's `textures/gui/signs` are not
  in the release) —, the side's lines from the start (it opened empty, so Done erased the sign), in the colour the sign
  shows (darkened without glow ink, as the game's screen), a line refusing what would not fit, § and control characters
  left out, Up, Down and Enter moving round the four lines, the lines sent however the screen closes (Escape too, as the
  game's `removed()`; JSON strings to 1.8 as mineflayer does; a screen opened over it — a window the server opens — ends
  it as in the game: the lines sent, the editor not shown again with its first lines when that screen closes), Done
  (`gui.done`, 200 × 20, 144 pixels under a quarter of the height), closed when the sign is gone. The client's markdown
  editor for operators (it asked the server for its commands at each sign and wrote pre-1.20 `Text1-4` with `/data
  merge`) is off for good through clientConfig (`wysiwygSignEditor: 'never'`, forced, with the sign editor forced on).
  The game opens the editor only for a sign whose lines are plain text (SignBlock#hasEditableText): a sign with a
  translation is not editable, there as here. Checked 2026-12-11 on a scratch vanilla 26.1.2 server (flat world, its
  console by RCON), one headless client: dyed, glow-inked, bold, underlined, translated (French) and two-sided signs,
  standing, wall and hanging, and patterned banners (front and back) drawn from the chunk's data; a sign's text and dye
  and a banner's patterns changed by `/data merge` drawn again within 2.5 s; the editor opened on a sign with its two
  lines, its French title and Done, a line wrapping from the first to the fourth with Up, 30 typed `w` kept to 15 (90
  pixels), Escape closing it and the server holding the four lines, the sign redrawn from its answer; then a text
  display "[Shop]", an armor stand named "[NPC] Bob" and a translated text display drawn (the last on a plate as wide as
  its French text), a glow-inked sign's underline and strikethrough, and a screen opened over the editor sending its
  lines at once (the server held them) and leaving no editor behind when closed. Not done: obfuscated text on signs
  (drawn plain), the glow outline the game drops past 16 blocks (always drawn), banners swaying in the wind (the cloth
  is in the static block model), patterns on shields and banner items, the screen's own sign textures
  (`textures/gui/signs`, `hanging_signs`: the chains of a hanging sign's are not drawn), the world's sign changing while
  it is typed (it changes when the server answers), Mojangles' few glyphs wider than the game's (f, k, l, space: a full
  line looks a little wider; what fits is the game's), a sign texture already drawn keeping its language when the player
  switches it. (All but Mojangles' glyphs done since: "Banners, shields and signs completed", below.)
- **Banners, shields and signs completed** (the banners-shields-signs patch of wave 4: the client's `src/bannerItems.ts`
  (and its test), `src/blockEntities.ts`, `src/react/SignEditor.tsx`, `SignEditorProvider.tsx`, hooks in
  `src/mineflayer/itemModelContext.ts` and `src/react/inventory/sharedConnectorSetup.ts`, the editor's pictures copied
  by `rsbuild.config.ts`; its minecraft-renderer change — `three/bannerItems.ts`, `three/signEffects.ts`,
  `bannerRenderer.ts`, `blockEntityAnimations.ts` (and its test), `mesher-shared/blockEntityParts.ts`,
  `signTextureCache.ts`, `sign-renderer/`, `chunkMeshManager.ts`, `appShared.ts`, `specialItems.ts`, three calls in
  `worldRendererThree.ts` —;
  read in the 26.3 client jar: BannerRenderer and BannerFlagModel, ShieldSpecialRenderer, `Lighting` and
  `shaders/include/light.glsl`, AbstractSignRenderer, SignEditScreen and HangingSignEditScreen, GuiBannerResultRenderer).
  - *Patterned banners and shields as items* (BannerSpecialRenderer, ShieldSpecialRenderer →
    BannerRenderer.submitPatterns): in the hand (first and third person), on the ground, in item frames and shelves,
    worn on a head (a pillager captain's ominous banner), with the stack's `banner_patterns` (a registry id — the
    server's `banner_pattern` registry, else the game's order: the item model context's `bannerPatternAsset` — or an
    inline pattern) and a shield's `base_color` (a dye's name since 26.3, its id in 1.21.4), or before 1.20.5 its
    `BlockEntityTag` (`Patterns`, `Base`). The model is the one a plain item has (the block's banner_0 turned as
    rotation 0; the shield's plate and handle) on one texture of its own: the game's `entity/banner/banner_base` or
    `entity/shield/shield_base`, the base layer tinted by the base colour, each pattern's mask
    (`textures/entity/banner|shield/<pattern>.png`, the release's) tinted by its dye, at most 16 — composed once for
    every stack that looks the same, released with the last one (reference counted). A plain banner keeps its block
    model and a shield without patterns nor base colour its no-pattern texture, as in the game. The ominous banner is a
    white banner with its eight layers (`Raid.getOminousBannerInstance`), drawn so.
  - *Their inventory icons*: the same model and texture under the model's gui display transform (item/template_banner,
    item/shield), orthographic, at the slot's resolution as the game draws a 3D item there (16 pixels × the GUI scale ×
    the device's pixel ratio, at most 128; one icon per look and size), its faces
    shaded by the GUI's flat item lighting (gui_light front: `ITEMS_FLAT`, min(1, 0.6 × both lights + 0.4)); until it is
    drawn (its textures loading) the plain icon shows and the slot asks again at the next tick.
  - *Banners sway* (BannerRenderer: each flag turned about its top edge by (−0.0125 + 0.01 cos(2π t)) π, t =
    (floorMod(x·7 + y·9 + z·13 + gameTime, 100) + partial tick) / 100: between −0.45° and −4.05°, its bottom out from
    the pole or wall, neighbours out of phase): the cloth of the block's model is meshed with the animated parts
    (`blockEntityParts.ts` kind `banner`: its pivot on the pole's axis 88/3 pixels up, a pixel off the wall for a wall
    banner; a standing banner's 22.5° element turns applied to its pivot and axis) and turned every frame, after the
    frame's culling and only in the sections drawn (a flag out of view or too far is left as it was and catches up when
    it shows), one upload range a section, the patterns' planes in a `flag` group turned with it; the level's game time
    counted on by the local ticks as ClientLevel.tickTime does, set again from the app's (`bot.time.age`, the item model
    context's `gameTime`) when the server's time update — every 20 ticks — brings a new value more than 2 ticks off the
    count. Not counted as a moving part for the sun shadows (they are not drawn again for flags that never stop).
  - *Backs*: a wall banner's patterns on its back too, and a wall sign's back text (against the wall, seen through
    glass), as the game draws both sides of every flag and sign.
  - *Sign text*: obfuscated text as random glyphs of the same width (FontSet#getRandomGlyph: the default font's Latin
    glyphs by advance, spaces kept), its texture drawn again 20 times a second while a sign using it is within 32 blocks
    (the game draws it every frame; a sign texture is ~650 KB to upload); glow ink's outline only within 16 blocks of
    the camera entity — the player, or the entity spectated: its position (the feet, the camera's eye height below its
    point) to the sign block's centre —, or for black text, or through a spyglass in first person
    (AbstractSignRenderer.isOutlineVisible) — a side with both textures
    shows the one that applies; every sign drawn again when the player's language changes (`textComponentsChanged`, the
    texture cache keyed by it).
  - *The editor*: the game's pictures `textures/gui/signs/<wood>.png` (24 × 26 at 3.9, a wall sign's 12 rows) and
    `textures/gui/hanging_signs/<wood>.png` (16 × 16 at 4.5, with its chains), mc-assets' copies (the same bytes as the
    26.3 jar's), copied into the release (`app/textures/gui/`, fetched when the editor opens); poplar among the woods;
    what is typed shown on the sign at once (SignEditScreen#setMessage sets the block entity's text: here the side's
    lines in the client's world, a line as it was when the screen opened keeping its component, the section drawn again;
    the server's update replaces it).
  - *The loom's result*: left as the flat composite — the game draws the 3D flag's front facing the screen under
    `ITEMS_FLAT`, whose shade for a face toward the viewer is min(1, 0.6 × (0.960 + 0.097) + 0.4) = 1: full bright, the
    same pixels.
  Checked 2026-12-11 (two headless runs, the client's 26.3 path, a scratch vanilla 26.3 server: flat world, RCON): five
  standing banners and a wall banner swaying (the six cloths in the animated parts, the patterns' planes turned with
  them, the angles between −0.5° and −4.0° and moving: neighbours −3.75°, −4.03°, −3.97°, −3.58°, −2.94°, 1.25 s later
  −3.75°, −3.19°, −2.44°, −1.66°, −0.99°); a wall banner's and a wall sign's backs seen through glass; a black banner
  with a skull and the ominous banner in item frames, an armour stand holding a patterned banner and a yellow shield
  with a red cross and wearing the ominous banner; the patterned banner in the main hand and the shield in the off hand
  in first person, and their icons in the hotbar and the survival inventory (ominous banner, skull banner, cross shield,
  blue shield; the plain shield and banner as before); a sign with obfuscated and bold lines (other glyphs each draw,
  the server keeping its styled lines after the editor closed with Escape), a red glow-inked sign outlined 3 blocks away
  and not 22 blocks away; a translated sign drawn again when the language went from French to English; the hanging
  sign's editor with its chains, "Salut" typed shown on the world's sign before Done and held by the server after it;
  the standing sign's editor (its post) and the wall sign's (the board alone). No request outside the site, no error but
  an older one (`textures/1.16.4/entity/horse/horse_zombie.png`, a zombie horse). After the review, two more runs (the
  same setup): the sway's game time read every frame for 3 s — never going back, 20 ticks a second, 24.61 ticks over
  1231 ms while the server's time came in steps of 20 (ages 1359, 1379, 1399, 1419), where it had moved in 20-tick
  jumps with a 3-tick sawtooth between them; the banners' section out of view (the player two sections away, facing
  away) left unswayed with no upload range queued, swayed again as soon as the player turned to it; the red glow-inked
  sign outlined with the player's feet 15.975 blocks level from its centre (the eyes would be past 16) and not at 16.05;
  the patterned icons 32 × 32 pixels in 32-pixel slots at GUI scale 2 (1280 × 720) and 48 × 48 in 48-pixel slots at
  GUI scale 3 (a 1920 × 1080 window: 1280 × 720 allows 2 at most), sharp. The renderer's test
  (`three/blockEntityAnimations.test.ts`) keeps the sway's time steady between the server's updates and a section not
  drawn untouched.
  Not done: a torch put beside a sign in a closed box at night was not seen lighting it — nor the blocks around it, nor
  the renderer's light cache (block light 0 for 25 s): the light update did not reach the client in that run, so the
  signs' and banners' relight is unverified (their light is the mesher's, sent with every remesh of their section, a
  light update's too: they are lit with their blocks); player heads still take no block light (an entity material lit by
  the scene's lights); the creative inventory's and recipe lists' ominous banner
  (`enrichItemStackLazily`, resolved once) shows the plain icon the first time; Space Squid (single player) and the 26.1
  private worlds were not run (the same code; their pattern registry the login packet's or the server's).
- **Block entities that move, and the other players' cracks** (`src-patches/0071-block-entity-animations.patch`,
  2026-12-11: the client's `src/blockEntityEvents.ts`, two lines in `src/appViewer.ts` and
  `src/mineflayer/plugins/mouse.ts`; its minecraft-renderer change — `mesher-shared/blockEntityParts.ts`,
  `three/blockEntityAnimations.ts`, `three/blockEntityOverlays.ts`, `three/world/breakingCracks.ts`, the meshers,
  `chunkMeshManager.ts`, `blockEntityMetadata.ts` —; mc-assets' ender chest blockstate; the `book` model layer in
  `tools/minecraft/entity-models.mjs`; read in the 26.3 client jar: ChestRenderer and ChestModel, ChestLidController,
  ShulkerBoxRenderer, BellRenderer and BellModel, BellBlockEntity, DecoratedPotRenderer,
  ClientLevel.destroyBlockProgress, LevelRenderer, BeaconRenderer, BeaconBlockEntity, EnchantTableRenderer,
  EnchantingTableBlockEntity, LecternRenderer, BookModel, CampfireRenderer, ShelfRenderer, TheEndPortalRenderer,
  TheEndGatewayRenderer and its rendertype_end_portal shader). The game's block events (`block_action`, the raw packet:
  mineflayer's chestLidMove drops a repeated value and takes bells for chests) go to the renderer (WorldView
  `blockAction`), as ClientLevel.blockEvent gives them to the block named: a chest's lid (chest, trapped, ender, the
  copper ones; both halves of a double chest) opens while its count is above 0 — ChestLidController's ±0.1 a tick, drawn
  turned by (1 − (1 − openness)³) × 90° about its back edge —, a shulker box's lid rises half a block along its facing
  turning 270° (±0.1 a tick), a bell swings 50 ticks, sin(t/π)/(4 + t/3) about the axis of the side struck, a decorated
  pot tilts (7 ticks) or twists (10), a note block played shows its note (NoteBlock.triggerEvent: the `note` particle
  1.2 above it, coloured by its note / 24, none for a mob head's or custom head's sound). Their moving parts — a chest's
  lid and latch, a shulker box's lid, a bell's body, the whole pot, found in the block's own model (mc-assets') — leave
  the section's static mesh for its "animated parts", one small mesh per section drawn with the terrain's shader (the
  same light, ambient occlusion and fog as the rest of the block: a closed chest looks as before), its vertices turned
  about the part's pivot only while it moves; a section meshed again keeps an open lid open. With sun shadows on, the
  parts cast as the rest of the block (a depth caster per parts mesh in the shadow pass, `modules/sunShadows.ts`; the
  map is drawn again, at most twice a second, while a part moves). The ender chest no longer faces backwards (mc-assets'
  blockstate turned it 180°). Another player's breaking (`block_break_animation`) is drawn as the game's
  ClientLevel.destroyBlockProgress: one entry per breaker, the highest stage on each block, forgotten 400 ticks after
  its last update, none beyond 32 blocks, a block changed under it taking the new model, air ending it, cleared on a
  world switch; every crack, the player's own too, lies on the block's model (its quads, UVs from the vertex's place in
  the block as SheetedDecalTextureGenerator, each face turned to its direction) blended as the game's crumbling pipeline
  (2 × texture × what is behind) instead of a stretched box multiplied over it. Over their block (mesher `overlays`):
  the enchanting table's book (the game's `book` model layer, its texture the release's
  `textures/entity/enchantment/enchanting_table_book.png`; it floats, turns toward the nearest player within 3 blocks
  and opens, pages flipping, else closes and turns slowly — bookAnimationTick), the lectern's open book, a campfire's
  (4) and a shelf's (3) items placed as their renderers place them (the items' `fixed` look; lit by the block's light
  through copies of their materials: a block item is drawn with the world's shared block material, which must stay
  untinted), the end portal's and end gateway's starfield (the game's shader: 15 or 16 layers of end_portal.png over
  end_sky.png projected on the screen; the gateway's faces its neighbours leave), and the beacon's beam: the client
  finds beacons in the columns' block entities and block changes and does what BeaconBlockEntity.tick does — the
  sections of the blocks above (stained glass or panes start a section of their dye's colour, the next ones an average;
  a block that stops light, bedrock aside, ends the beam), the pyramid's levels every 80 ticks — and the renderer draws
  each section as BeaconRenderer (the inner beam turning, the translucent glow, the texture scrolling, wider than 96
  blocks away, the last section 2048 blocks high; WorldView `beaconBeams`). No sound is added: the server sends them.
  Checked 2026-12-11 on a scratch vanilla 26.1.2 server with two headless clients (one acting, the other watching; four
  browser runs in all, the last two on the final build): single, double, trapped, copper and ender chests and shulker
  boxes (upright and sideways) opening and closing, the ender chest facing the right way, a stair's crack seen by the
  other player on the stair's shape and gone at the abort, the player's own crack on the same model, the pot's wobble
  and the bell's swing written in the watcher's renderer (29 poses over 2.4 s, the angle decaying from 0.15 rad), the
  note particle (note 6: colour 0.25), the enchanting table's book turned toward the watcher and open, the lectern's
  book, a campfire's 4 and a shelf's 3 items (a log and stone among them: the world's block material stayed white at
  midnight while the shelf's copies took the night's light), the end portal's and gateway's starfield (the shader
  compiles, no console error), a beacon's beam white then red above a red glass block, the chests' parts drawn in the
  sun shadows' depth pass (2 casters); no request outside the dev server. 693 chests in view (4 parts meshes, 13 936
  triangles moved out of the static mesh, not added), one browser, SwiftShader, 2 × 60 frames each: frame median 100.1 /
  100.2 ms with this change, 102.8 / 100.0 ms with the r5 release it starts from, 100.6 / 100.1 ms with this change
  again (p90 117 / 128-117 / 117 ms): no difference measured. Not done: pistons sliding (the client would have to
  resolve the pushed blocks as PistonStructureResolver, with each block's push reaction, which minecraft-data lacks),
  the spawner's and trial spawner's turning mob, the vault's item, the conduit's cage and eye, the end gateway's beam
  (when it teleports or spawns), decorated pots' sherd faces, dyed shulker boxes' own colours (mc-assets draws every
  dyed box with the white texture), Christmas chests, cracks on a chest drawn closed while it is open; the campfire's
  and shelf's items need the main-thread renderer (the off-thread one, which Orthros does not offer, has no block entity
  data).
- **Held items and worn armour** as the game draws them (`src-patches/0072-held-items-armour.patch`, 2026-12-11:
  minecraft-renderer's `lib/itemDisplay.ts`, `lib/specialItemSpec.ts`, `lib/itemUseAnimation.ts`,
  `three/specialItems.ts`, `three/handUsePose.ts`, `three/entity/armorLayers.ts` and hooks in `entities.ts`,
  `holdingBlock.ts`, `appShared.ts`, `lib/items.ts`, `liveItems.ts`, `mobTextures.ts`, `EntityMesh.ts`; mc-assets' item
  definitions resolver; the client's `src/mineflayer/useItemAction.ts`; read in the 26.3 client jar:
  FirstPersonHandsAndItemsRenderer, ItemTransform, ItemTransforms, ItemUseAnimation, SpearAnimations, ItemInHandLayer,
  CustomHeadLayer, EquipmentLayerRenderer and the jar's item models).
  - **Display transforms.** An item is placed by its model's `display` for the context (ItemTransform.apply: translation
    in pixels, X then Y then Z turns, scale; the left hand's translation x and Y, Z turns negated), found up the model's
    parents (the nearest that has one; a model naming only the right hand's gives it to the left), in first person (the
    left hand's mirrored back into the hand scene the renderer mirrors), on the ground (a block a quarter, an item half
    a block), in item frames (ItemFrameRenderer: turned by the item's eighths of a turn about +Z — clockwise as seen,
    the sense a framed map turns —, at half its size, then its `fixed` display) and in players' hands in third person
    (ItemInHandLayer: from the arm, X −90°, Y 180°, (±1, 2, −10) px). The hard-coded "handheld" and "block" transforms
    of the first person, and the ground's and frames' scales, are gone. The few displays the asset store lost
    (item/generated, the shield, the conduit, the dragon head, an inventory sprite in their place) are the jar's.
  - **Special items in 3D** (the item definition's `minecraft:special` and `minecraft:composite`, which mc-assets' patch
    now returns with their base model, transformation and parts): heads and skulls, banners (their base colour), beds
    (head and foot), chests (normal, trapped, ender, copper), shulker boxes (a dyed one: the white box tinted by its
    dye), the conduit, decorated pots and copper golem statues, drawn with the world's block-entity models in the
    orientation the item definition's transformation gives them (a head's X half-turn: its face toward +Z, out of a
    frame, toward the player in hand — the store's block state rotation 8; a banner's front toward +Z); the shield with
    the game's ShieldModel (plate and handle) in its item space; the trident in hand and raised to throw with the thrown
    trident's model. The inventory keeps its sprites.
  - **First-person use poses** (`handUsePose.ts`, the game's switch on ItemUseAnimation): the bow drawn (pull, shake at
    full draw, the scale along the arrow), the crossbow charging (its charge time, 25 ticks less 5 per Quick Charge
    level) and loaded (moved to the centre in the main hand), the trident raised, a blocking item that is not a shield,
    the brush (each arm's own pose), a bundle's swing, the riptide spin; a spear's raise
    (SpearAnimations.firstPersonUse, from its `kinetic_weapon` component) and stab (`attack_animation`). The ticks are
    the item models' (counted from the use's start without the session's cap). The use session's action comes from the
    item (its consumable component's animation, else the trident, spear, spyglass, goat horn, brush, bundle, a
    non-shield blocking item; the crossbow's charge time): the movement slowdown applies to them all.
  - **Worn armour** (HumanoidArmorLayer, EquipmentLayerRenderer): the equipment asset of the piece's `equippable`
    component, else of its material (leather, chainmail, iron, gold, diamond, netherite, copper; the turtle helmet's
    turtle_scute), its layers from the release's `textures/entity/equipment/humanoid[_leggings]/` — leather dyed (undyed
    0xA06540) under its overlay —, and an armour trim over them: `trims/entity/humanoid[_leggings]/<pattern>` recoloured
    from `trim_palette.png` to the material's palette (its darker one on armour of the same material), the pattern and
    material from the server's `trim_pattern` and `trim_material` registries (the client's `itemModelContext.ts` keeps
    both) — composed into one texture per combination (`mobTextures.ts`: a paletted layer). The trims' textures and
    palettes are mc-assets' (`textures/trims/entity` and `color_palettes` in the release, 89 files, 10 KB, fetched only
    when a trimmed piece is drawn). The composed textures are shared and counted: given back when a piece changes or is
    taken off, or its wearer leaves. Each piece follows the parts it covers (its bones carry the motion of the wearer's:
    a player's head, body, arms and legs — the chestplate's arms too, and crouching —, a zombie's limbs, an armour
    stand's pose; only for an entity wearing some), at the game's sizes (HumanoidModel.createArmorMeshSet and
    createBaseArmorMesh: the outer layer 1.0 — helmet, chestplate and its arms —, the helmet's hat layer 1.5, the boots
    0.9, the leggings 0.5 and their legs 0.4; the helmet on the head). A head or a block worn on the head
    (CustomHeadLayer): a skull 1.1875 times its size facing forward, a player head (its skin) at the same size from the
    neck, a carved pumpkin or another block at 0.625 of a block by its `head` display.
  - **Checked** 2026-12-11 against a scratch vanilla 26.1.2 server (offline, flat, RCON) in headless Chromium (two runs,
    `check-held.mjs`, 7/7, no page error, no request outside the page's origin): in first person a shield (its back,
    then raised), a bow drawn, a crossbow charging and loaded, a trident held and raised, a bed, a banner, a skull, a
    chest, a sword with a shield in the off hand (on the left, raised); its own model in third person in a dyed leather
    tunic, gold-trimmed iron leggings, copper boots, a diamond-trimmed diamond helmet, then a skeleton skull and a
    carved pumpkin on its head, a raised shield in front of the hand; a zombie with a creeper head and armour, an armour
    stand posed in netherite with an amethyst trim and dyed leggings, item frames (a shield, a sword, a bed) and dropped
    items (a shield, a bed, a sword, stone). After the review (`check-fix.mjs` 5/5, `check-map.mjs` 6/6): framed
    swords and an arrow at ItemRotation 0, 1 and 2 turned clockwise as seen, as the game turns them; framed zombie,
    creeper and player heads and a skeleton skull showing their face; a zombie head and a player head worn facing
    forward at the skull's size; a zombie wearing a creeper head, iron leggings and diamond boots; the armour's new
    sizes. A framed map at rotation 1 is drawn, but the new map was still blank: its turn was compared in the code only
    (the same +Z sense). Not seen: the riptide spin, the brush, bundles, goat horns and spears, glints on special items,
    single player (Space Squid 1.21.4), the multi-threaded renderer.
  - **Not done:** patterns on shields and banner items (a player head item has its profile's skin since wave 4:
    "Players' skins"); (the vanilla spears' use pose, without the `kinetic_weapon` the server never sends: done since,
    "Spears and the 26.x weapon components"); mobs' held items (their bedrock models keep the renderer's own placement, a
    special item flat); horses' armour and saddles and wolves' armour on the renderer's horse and wolf models, a
    strider's saddle (pigs' and camels' saddles, the happy ghast's harness and llamas' carpets are drawn: "Entity
    models", "Mob variants"); the legacy hand renderer. (Mobs' held items, mounts' armour and saddles: "What mobs
    wear" below.)
- **What mobs wear** as the game draws it (`src-patches/00NN-mob-equipment-layers.patch`, 2026-12-11: minecraft-renderer's
  `three/entity/mobEquipment.ts`, `mountModels.ts`, `humanoidLayers.ts`, hooks in `entities.ts`, `mobLook.ts`,
  `mobModels.ts`, `vanillaEntities.ts`, `vanillaModel.ts`, `armorLayers.ts`, `entityInvisibility.ts`; the game's models of
  `tools/minecraft/entity-models.mjs`, its output's digest in `lock.json`; read in the 26.3 client jar with `javap`:
  EquipmentLayerRenderer, SimpleEquipmentLayer, WolfArmorLayer and Crackiness, LlamaDecorLayer, WingsLayer and
  ElytraModel, ItemInHandLayer, CustomHeadLayer, the horse, donkey, llama, wolf, strider, nautilus, copper golem, bogged
  and parched renderers and models, AbstractHorse.tick, the jar's `equipment/*.json`):
  - **Mounts on the game's models.** Horses, donkeys, mules, skeleton and zombie horses, llamas and trader llamas,
    wolves and striders are drawn with the game's own models (the renderer's older OBJ horse, llama and wolf and its
    Bedrock strider are no longer used; the donkey's and mule's OBJ textures, looked up under a version folder the
    release lacks, 404ed), each moved as its model's `setupAnim`: AbstractEquineModel with the horse's client animations
    of AbstractHorse.tick (eating, flag 16; rearing, flag 32; the mouth, flag 64; the tail's swish), a donkey's and a
    mule's chests while carried, LlamaModel (its chests), WolfModel (its tail by anger and health, sitting, its head
    tilted while it begs), StriderModel (its body turned with its head unless ridden, its bristles waving). Their coats,
    markings, variants and collars are "Mob variants"' textures.
  - **Equipment layers** (SimpleEquipmentLayer, EquipmentLayerRenderer): each a layer of the mob's model — its parts
    move with the body's —, hidden until its item's texture is on: a horse's body armour (HORSE_BODY on the horse
    model, UNDEAD_HORSE_ARMOR on skeleton and zombie horses: leather dyed — undyed `0xA06540` — under its overlay,
    copper, iron, gold, diamond, netherite) and every equine's saddle, its reins shown only while ridden
    (EquineSaddleModel); a wolf's armour (the armadillo scute, its overlay only once dyed, its cracks by the durability
    left: below 0.95, 0.69, 0.32 — Crackiness.WOLF_ARMOR); a llama's carpet or a trader llama's blanket on its decor
    layer, a baby's on its own (it was composed into the adult's OBJ texture); a strider's saddle; a nautilus' and a
    zombie nautilus' armour and saddle. The item's asset is its `equippable` component's when the stack has one, else
    the vanilla item's by its name (a server sends only the components that differ from the item's); the glint over
    the layer when the item has one; adults only where the game has no baby model for the layer. From older versions:
    a saddle from the metadata (a strider's `saddle`, a horse's flag 4, before 1.21.5), a horse's armour from its
    chest slot and a llama's carpet from its `swag` dye (before 1.20.5).
  - **Held items of the renderer's own humanoid models** (ItemInHandLayer): zombies, husks, drowned, skeletons, strays,
    wither skeletons, zombified piglins, piglin brutes and armour stands (Bedrock models: the game's right arm is the
    bone named left), piglins, zombie villagers and pillagers (OBJ models), a vindicator only while aggressive: from the
    game's arm part — found from its pivot, moved as the mob's animations move the bone or mesh — turned −90° about X
    and 180° about Y, (±1, 2, −10) px along, then the item model's own third-person display (a special model in 3D: the
    shield, the trident, banners…), the main hand's item in the main arm (left-handed: Mob flag 2). The babies on the
    game's models hold theirs by the same display, at the baby's (0, 1, −4.5); the copper golem in its arm
    (CopperGolemModel.translateToHand: turned a quarter outward while idle, 0.55 of its size while carrying).
  - **Wings** (WingsLayer): a player's elytra is its skin model's wings in the elytra's texture, or in its owner's cape
    while the cape is shown, with the glint, the cape hidden meanwhile (the elytra's texture was put on the cape, both
    drawn); zombies, skeletons, piglins and their kin and armour stands wear one too: ElytraModel (a baby's at half
    size) at the model's root, 2 px behind, at rest, with the glint, moved each frame as the model moves from where it
    was made (`poseWings`: in the body's pose stack, as WingsLayer draws — the death fall, sleep, Dinnerbone's and
    Grumm's flip, the shaking turn the wings with the body).
  - **Heads and armour of babies and invisible mobs**: a head or a block worn by a baby on the game's model is on its
    head part (CustomHeadLayer: a skull 1.1875 times its size, a carved pumpkin at 0.625 of a block — larger than a
    baby's 6-pixel head, as in the game); a baby's armour takes its `equippable` asset and the glint (no trim:
    EquipmentLayerRenderer draws none on HUMANOID_BABY); an invisible mob's equipment layers, armour, held items and worn
    head stay drawn (its baby armour, its babies' items and heads were hidden with the body). The worn armour also
    follows the OBJ models' parts (a piglin's, a zombie villager's limbs).
  - **The bogged and the parched** on their own models: the bogged's mushrooms (gone once sheared: BoggedModel.setupAnim,
    metadata `sheared`) and its clothes (SkeletonClothingLayer),
    the parched's own clothes (its model), each with its armour model set, HumanoidModel.setupAnim from its own parts'
    rest (the parched's arms are wider apart), its bow aimed while aggressive and its arms out without one, its held
    items, a worn head and wings.
  - **Size**: the game's models file grows from 141.6 to 181.1 KB (16.1 to 18.5 KB gzipped); the page's JavaScript by
    6 KB brotli (+0.07 s at 85 KB/s), the multi-threaded renderer's worker by 5 KB; nothing else on the first join — the
    equipment textures are fetched when a mob wearing them is drawn. A first join measured on a slow link (2026-12-11:
    two cold browser contexts started together, each throttled as `check.mjs --net 85` does — 85 KB/s, 100 ms —, both
    joining FC2M2 from the title screen; r6 from orthros.service, this build from a dev server): r6 title screen 41.5 s,
    world shown 73.6 s, 4475 KB over HTTP; this build 40.1 s, 70.0 s, 4449 KB — no difference beyond the run's noise
    (one run each).
  - **Checked** 2026-12-11 against a scratch vanilla 26.3 server (Mojang's, offline, flat, mobs summoned by RCON with
    `NoAI`) in headless Chromium through the slot guard, the client's 26.3 path, no page error, no request outside the
    page's origin, no texture missing: horses in enchanted diamond armour and saddle and in blue-dyed leather armour, a
    saddled donkey and mule with chests, a zombie horse in iron armour, a saddled skeleton horse, a llama in a red
    carpet with chests, a trader llama's blanket, a baby llama's blue carpet, a sitting wolf in red-dyed cracked armour,
    an ashen wolf in undyed armour, a saddled strider, a nautilus in gold armour with a saddle, the copper golem's poppy
    (in its arm: its orientation not compared with the game), a zombie with an elytra (with its glint), an iron sword and
    a 3D shield, an armour stand posed with an elytra, a sword and a torch, a baby zombie wearing a carved pumpkin and an
    enchanted chestplate holding a golden sword, invisible zombies (an adult's diamond helmet, leggings and boots and its
    axe; a baby's creeper head, gold chestplate and iron boots), a piglin with a crossbow in gold armour, a zombified
    piglin and a piglin brute with golden weapons, a drowned's 3D trident, a skeleton's, the bogged's and a parched's
    items and armour, the bogged's mushrooms, a pillager's crossbow, a wither skeleton's sword and skull; the player's own
    elytra with its glint in third person, the horse's reins shown once ridden; after the review (same setup): a sheared
    bogged without its mushrooms beside an unsheared one with them, a Dinnerbone zombie's wings upside down with it, a
    killed zombie's wings tilting with its body through the death fall (their up axis the body's at each sample). One
    unit test (`src/mobEquipmentLayers.test.ts`: assets, dyes, cracks, older versions' slots).
  - **Not done**: pigs' and camels' saddles keep their own layers (an invisible saddled pig's saddle is hidden, a 1.21.4
    pig's metadata saddle not drawn); the piglins wear the humanoid armour model (the game's piglin set is wider);
    head items on the OBJ models' heads (villagers, illagers — a raid captain's banner —, witches); the vex's, allay's,
    fox's, witch's, panda's, dolphin's and villager's held items keep the renderer's own placement or are not drawn, an
    evoker's and illusioner's while casting too; the bogged and the parched lose the attack swing (entity animation 0
    moves the renderer's own rigs); a wolf shaking off water, a horse's legs slowed in water; the copper golem's
    antenna block (BlockDecorationLayer). Not seen in a browser: the 26.1 and older versions' paths, a player's cape
    on its elytra, the multi-threaded renderer.
- **Players' skins** as the game draws them (`src-patches/0023-player-skins.patch`, with its minecraft-renderer change):
  a profile without a skin of its own — everyone on an offline-mode server such as FC2M2 — gets the game's default skin
  of its UUID (`DefaultPlayerSkin.get`: `floorMod(uuid.hashCode(), 18)` over the nine slim then the nine wide skins of
  the client's assets, bundled — `defaultSkinForUuid` in the renderer's `lib/utils/skins.ts`), slim arms included, for
  the other players, the player's own model in third person, their first-person arm (with its sleeve) and the
  inventory's preview; player heads — placed, worn, and as items in hand, on the ground and in frames (the skull
  model with the stack's skin: `withHeadSkin` in the renderer's `lib/specialItemSpec.ts`, `specialItems.ts`) — and
  mannequins (their `profile` entity data) show their profile's skin patch, else the default skin of their UUID — a
  profile known by its name only: its name's offline UUID (`UUIDUtil.createOfflinePlayerUUID`, MD5 in
  `lib/utils/textureUrls.ts`); a profile with neither, as a mannequin's by default: the nil UUID's, slim Alex —, a
  head without a profile Steve (ResolvableProfile.partialProfile, DefaultPlayerSkin, ClientMannequin, read in 26.3's
  classes). Nothing is asked of the game's texture server: a `textures.minecraft.net` URL is loaded only through the
  config's `skinTexturesProxy`, which Orthros leaves empty (`clientConfig`), so such a texture shows as its profile's
  default skin, as the game does while it cannot download it (a server-side cache of those textures would need one
  fetch per texture from Orthros' server: not done without the owner's agreement). Nor of any other site (2026-12-11,
  wave 4 `outside-requests-hardening`; the renderer's `lib/utils/textureUrls.ts`, decided on the URL as `fetch()`
  resolves it — a URL holding a space, a control character or a backslash refused: " //host/x", "\\host\x" or
  "/\host" looked relative and named another site): a profile's texture is taken only as the game takes it, from its
  texture server through that proxy, which must be of the page's own site (`profileTextureUrlOf`: no other address of
  this site either — its routes are not textures, one redirects to Google —, no image inlined in the profile); and
  every texture the renderer loads (`loadImageFromUrl`, skins `isLoadableTextureUrl`) is an image the client holds
  (`data:`, `blob:`) or one of the page's own site. A player's skin is never looked up by name (`loadSkinFromUsername`
  asked playerdb.co when its option was on: it answers none). Checked 2026-12-11 (scratch vanilla 26.1.2, client on
  26.1, headless Chromium): a framed and a dropped player head, a placed one, a head in hand and two mannequins whose
  profiles' textures were " //host", "\\host", "/\host", this site's Google sign-in route and the texture server drew
  their UUIDs' default skins (the empty mannequin slim Alex), no request left the page's origin nor reached the sign-in
  route. Not done: the inventory's icon of a player head (the flat sprite), a skin patch's arm model, a profile known by
  name shown with its real skin (the game asks Mojang for it: the offline UUID's default skin instead). The game's Skin Customization screen
  is a section of the settings' Content tab (Skin Customization, the game's English as the rest of the settings: Cape,
  Jacket, Sleeves, Pant Legs, Hat, Main Hand): sent to the server in the client information as the connection opens
  (its configuration phase: "The connection's own packets") and at each change,
  applied to the player's own model, arm (on the left for a left main hand, mirrored as the game does) and preview; the
  other players' come from their entity data (`player_mode_customisation`, `player_main_hand`: hidden layers, the held
  item and the swing on the main hand's side).
- **Particles** as the game makes them (2026-12-11, `src-patches/0037-particles.patch`: a minecraft-renderer module
  `src/three/modules/particles.ts` with its test, the client's `src/particles/`; the game's code read in the 26.1
  client, net.minecraft.client.particle, ClientLevel, ClientPacketListener, LevelEventHandler and the entities' and
  blocks' particle methods). The client drew only block breaking, mining and eating fragments: no particle a server
  sends, no critical hit, heart, explosion, firework, smoke of a torch. The renderer's particle engine is the game's
  ParticleEngine: every 26.1 particle type with its provider's behaviour (lifetime, gravity, friction, size over age,
  sprites animated by age — mc-assets' particle atlas, the sprite lists of the game's `particles/*.json` —, colours,
  roll, the camera-facing or fixed quads of shrieks and vibrations), ticked 20 times a second and drawn between ticks
  where it moves, collisions with the blocks' collision boxes (the app's world: a particle whose fall is stopped stays
  where it landed, as in the game), lit by the light of its block through the world's lightmap — or its own: flames,
  lava, sparks, portals —, fogged as the blocks, in four instanced draws (the particle atlas' opaque and translucent
  layers, block and item fragments); 16384 at most, the oldest dropped first. A spawn is the game's `addParticle`: not
  made farther than 32 blocks or under the Particles option (Video settings, World: All, Decreased — one in three
  dropped —, Minimal — none but those shown always, one in ten —), unless its type or the server overrides the limiter.
  Fed by: the server's particles packet (its count and spread, every data: dust and transition colours, block states,
  items, effect colours, vibrations, trails…; the older versions' packets too); critical and magic critical hits
  (animate 4 and 5: 16 a tick around the entity for 3 ticks); entity events — death poof (60) and spawn poof (20),
  hearts of love (18), taming and trusting (6/7, 40/41), villagers' hearts, anger, joy and sweat, a dolphin's, a witch's
  magic, a totem of undying (35: its particles for 30 ticks), a rocket's explosion (17: the game's firework starter —
  small and large balls, stars, creepers, bursts, trails, twinkles, fade colours, the flash, the blast, large blast and
  twinkle sounds, near or far, late with distance), broken equipment's fragments, a fox's meal, teleports' portal
  trails, honey, drowning bubbles, a snowball's or an egg's end, a ravager's roar —; level events — bone meal (around
  the block for grass, nylium, moss, else in it), dispenser smoke, splash and lingering potions (the bottle's fragments
  and 100 swirls of its colour), an eye of ender's end, a spawner's flames, dragon's breath, evaporated water, lava
  fizz, a torch burning out, end portal frames, bees' and turtles' growth, a mace's smash, electric sparks, waxing,
  scraping, sculk charges and shrieks, eggs cracking, cobwebs —; explosions (the packet's particle and up to 512 of its
  blocks' particles, at All); what entities give off each tick (crit arrows' trail, tipped arrows' colour, a rocket's
  sparks, their effects' swirls, a sprinting entity's dust); the blocks around the camera (the game's animateTick: 667
  blocks drawn at random within 16 blocks and 667 within 32 each tick — torches, fire, campfires' embers, lava pops,
  drips through the ceiling under water and lava, specks under water, portals, ender chests, enchanting tables' letters,
  end rods, candles, furnaces, brewing stands, redstone wire, torches, ore, repeaters and levers, respawn anchors,
  crying obsidian, wet sponges, spore blossoms, mycelium, falling blocks' dust, wither roses, fireflies at night, sculk
  sensors, dried ghasts, bubble columns, beehives, falling leaves of each kind with their biome's colour and rain
  dripping through them —, and the Nether biomes' ash and spores); lit campfires' smoke columns, seen from any distance,
  from their block entities in the chunks and the block changes. Breaking and mining fragments go through the engine too
  when it runs (lit, colliding). Also: another player's off-hand swing (animate 3, mineflayer's `entitySwingOffHand`:
  the arm opposite the main one), and an entity's status 2 no longer read as damage from 1.19.4 (a spear's kinetic hit
  since 1.21.11: damage comes in `damage_event`). Not done (block markers, the pointed dripstone's drips and end
  gateways' particles came with the package below): trial spawners' and vaults' particles, other mobs' own ones (blaze
  smoke, enderman portals, slimes' landing…), the spyglass hiding nearby swirls, the cloud particle's pull to a player
  below; sounds of these events are "The player's own sounds"' and "Level events, jukeboxes and explosions"'. Checked
  2026-12-11 with a dev build on a scratch official vanilla 26.1.2 server (RCON, flat world; FC2M2 not used), headless
  Chromium/SwiftShader through the slot guard, twice: the renderer's count after `/particle` flame and dust (230-261),
  block, large smoke and hearts (166-220), a torch, a campfire and lava (40-44: smoke, flames, the campfire's smoke
  column), a cow's death poof, a large-ball firework with trail and fade (about 2800), a TNT's explosion (about
  3400-3700), a splash potion (175-217), a broken block (150), a totem of undying (157); screenshots in
  `/tmp/orthros-scratch/mcdev/particles/shots/`; no request outside the site (the sprint dust, the older versions'
  packets, the entity data read by key name, the world's column cache, the Nether biomes' lookup and the group placed
  again after a scene reset came after these two runs: type-checked, built and the engine's unit test run, not seen in a
  browser; the Nether's ash and spores not seen at all); the one page error, "The source image could not be decoded.",
  an entity texture's (seen on builds without this patch too). Cost: 4000 end rods, 0.92 ms a tick (20 a second) and
  0.55 ms a frame to fill the instances (Node on this server's CPU, the engine alone); in the browser, SwiftShader's
  frame time went from 67-83 to 83-100 ms (median) with them — its fill rate; not measured on a GPU, nor the p99 over
  minutes on the owner's machine.
  - **The blocks' own particles and the Particles option** (2026-12-11, the particles-ambient-and-options package:
    the client's new `src/animateTick.ts`, `src/particles/ambient.ts` rewritten, small changes in `particles/index.ts`,
    `particles/world.ts`, `sounds/blockAmbientSounds.ts`, `mineflayer/weather.ts`, and minecraft-renderer's
    `modules/particles.ts` and `graphicsBackendBase.ts`; the game's code read in the 26.3 client jar —
    `ClientLevel.animateTick`, `doAnimateTick`, `trySpawnDripParticles`, `tickWeatherEffects`, `calculateParticleLevel`,
    every block and fluid class with an `animateTick`, `ParticleResources` —, the 26.1.2 server's `Blocks` for the
    versions' differences):
    - one draw for the blocks' particles and sounds (`src/animateTick.ts`): the game's 667 blocks within 16 and 667
      within 32 a tick (`nextInt(r) − nextInt(r)` around the player's block), each handed with its state to the
      particles (`ambient.ts`) and to the soundscape (`blockAmbientSounds.ts`), which each had a draw of their own
      before; a state that does nothing is rejected by a table per state id. `window.animateTick.stats`: its cost, the
      listeners' included. The sounds that come with a particle in the game come from the same draw: a lava pop's
      `block.lava.pop` with its ember, a candle's crackle with its smoke (0.17 of the 0.3); the drips of pointed
      dripstone and beehives are heard where their particle lands (the particle engine's `DripstoneFallAndLandParticle`
      and honey's, volume 0.3-1), not from the soundscape's own simulation of the drop any more — so the Particles
      option makes fewer of them, as in the game.
    - the 26.3 table, block by block against the jar: pointed dripstone's drips (a free-hanging tip, 0.12 under a
      source of water or lava over the block it hangs from — 10 blocks of dripstone at most, mud as water where water
      does not evaporate —, else 0.02; the dimension's `visual/default_dripstone_particle`: lava in the Nether) and
      level event 1504 (a drip into a cauldron); end gateways (a portal particle per face it shows); lightning rods
      topping their column in a storm (thunder over 0.9, `nextInt(200)` ≤ the game time's place in its 200-tick cycle:
      1-2 electric sparks along the rod); falling leaves by kind and version (oak, birch, jungle, acacia, dark oak,
      mangrove: 0.01, tinted with the place's foliage colour, from 1.21.5; spruce's no longer in 26.3; cherry 0.1; pale
      oak 0.02; azalea's; 26.3's red, orange and yellow poplar leaves, 0.01, the pale oak's fall) under a block whose top
      is not full, and rain dripping through them where `Level.isRainingAt` above them (weather.ts); wet potent sulfur's
      bubbles under a water source (26.3, always shown: one in ten at Minimal) and its noxious gas sound (one in ten,
      the soundscape), and poplar leaves' ambient sound (one in 300, one overworld log and three of the same leaves
      around: `AmbientLeavesBlockSoundPlayer`); the block marker of a barrier or a light block held in creative (the
      held item's block drawn: its icon, `light_NN` by level, half a block wide for 80 ticks — also for a server's
      `block_marker` particles); soul fire's three large smokes always (its `canBurn` is always true), fire's by the 26.3
      flammable blocks (`FireBlock.bootStrap`), the soul campfire without embers, the nether portal's spread by its
      neighbours, the end rod's gaussian drift; the fluids' drips (`trySpawnDripParticles`: through the block under the
      fluid — not the `impermeable` glass —, out of its shape's bottom, or of a watertight fluid block), lava pops over
      air, specks in still and falling water; fireflies by the client's own light (the renderer's, as the soundscape:
      the server's goes stale where blocks changed); the beehive's honey seven times in ten; the biomes' ambient
      particles from the server's data (26.x `visual/ambient_particles`, a list or a modifier appending to the
      dimension's; before 1.21.11 the biome's `effects.particle`; else the Nether's four, Space Squid's case).
    - the Particles option everywhere: the rain's splashes (`tickWeatherEffects`: Decreased halves the tries, Minimal
      makes none — the rain is still heard), an eaten item's fragments (the limiter per fragment: `passLimiter`), and
      every particle above through `addParticle` (Decreased: one in three dropped; Minimal: none but the overridden
      types — campfire smoke, sparks, markers… — and one in ten of those always shown).
    - Checked 2026-12-11 (dev build, scratch vanilla 26.3 server on 127.0.0.1, RCON; FC2M2 and the private worlds not
      used), headless Chromium/SwiftShader through the slot guard, twice (`/tmp/orthros-scratch/mcdev/
      particles-ambient-and-options/check-particles.mjs`, `scene.mjs`; results and screenshots in its `check/`): in
      20 s by the scene's blocks, the particles the renderer made — 15 dripstone lava drops, 12 landed with 12
      `drip_lava` sounds, 19 honey drops landed with 19 `beehive.drip`, 60 sulfur bubbles and 5 noxious gas sounds, 442
      portal particles (nether portal, end gateway), 176 candle flames with 27 crackles, 2 red poplar leaves, spore
      blossom, campfire embers and columns, lava pops with their sound —; Decreased about two thirds of them, Minimal
      none but the campfire's smoke (overridden) and one sulfur bubble in ten (6 of about 60), the crackles and pops
      still heard, no drip heard (no drop made); the barrier held in creative: 16 markers in 6 s, the icon as the
      game's (its slash's way checked against the texture); a storm: 8018 rain splashes in 10 s at All, 2262 at
      Decreased (the tries halved, then the limiter), none at Minimal (the rain still heard, 24-28 sounds), 20-36 sparks
      on the rod at every level; the Nether: basalt deltas' white ash (18351 in 12 s) and crimson forest's spores (847),
      the biome read from the server's data; the final build again (oak leaves' tinted fall, 20 fireflies in 15 s at
      midnight by a firefly bush, the basalt deltas' ash seen from their ground). No request outside the site, no page
      error. Cost, the same slot, a torch-lit stone room (52 torches) for 20 s, the baseline r6 then this build and the
      other way round: frame time (median) 267 → 133 ms and 317 → 117 ms (SwiftShader), the page's main thread per game
      tick (every `physicsTick` listener: physics, soundscape, particles) 3.36 → 0.68 ms and 1.52 → 0.50 ms, the shared
      draw and both its listeners 0.27-0.34 ms a tick; the first join's code +2 KB (brotli). The baseline's frames also
      drew 2.8 times the particles (478-598 against 212-331): the renderer holds a frame's delta to 0.1 s, so under 10 fps
      the particles aged slower than the blocks made them — more particles, slower frames (in basalt deltas at 2 fps the
      count reached the 16384 cap). The engine now ticks by the time that passed (up to 10 ticks a frame, as the game's
      timer; its unit test) — built and tested in Node, not seen in a browser (after the two runs).
    - Not done: the potent sulfur's geysers and noxious gas clouds (its block entity's client tickers, 26.3: the
      particles `geyser_*` — their limiter overridden as the game's — and `noxious_gas` have no provider yet), the trial
      spawners' and vaults' client particles, the blocks' random offset (flowers, dripstone: the renderer draws them
      centred, so do the particles), the client information's `particleStatus` (still `all`: connection-and-settings).
- **The game's sounds** (2026-12-10) are Mojang's own files, served by Orthros — the self-host release fetched mp3
  copies from a GitHub repository (dimaka-love/temp-mc-sounds), which stops at 1.21.4: 26.1, the default client version,
  played no sound at all. The sound pack `data/engines/minecraft-sounds-26.1/` (`node tools/minecraft/sounds.mjs install
  [--engines-dir <dir>]`; `install-engine.mjs` runs it for a release built from sources; `tools/backup.sh snapshot`
  first when it writes in `data/`) holds 26.1's `minecraft/sounds.json` and every `minecraft/sounds/**.ogg` of its asset
  index, and for each older client version of `lock.json` `sounds` (the manifest's: 1.21.4, 1.20.4, 1.16.5, 1.12.2) the
  files it has and 26.1 has not, under `<version>/minecraft/sounds/` (renamed or removed since: the old music, ~83 MB) —
  4915 files, 422 MB on disk, identical objects hard-linked; each version's JSON pinned by its SHA-1 (piston-meta), its
  asset index by the SHA-1 the lock and the JSON give, each object by its index's (resources.download.minecraft.net). A
  file Mojang only re-encoded since (all of them, around 1.20.5) is 26.1's for every version. Its `release.json` says
  what it holds; an installed pack is never changed (new sounds: a new id). Since `0065-native-26-3.patch` it is
  `minecraft-sounds-26.3` (26.3's files, 26.2 and 26.1 among the older versions; the maps of 26.2 and 26.1 made from
  their own `sounds.json`, `lock.json` `sounds.maps`: a version's sound ids are its own — 26.3's start at 0 in
  minecraft-data, 26.1's at 1; each checked against its server's registries report); `sounds.mjs install` links the
  files an installed pack beside it already has (same path, same SHA-1) and downloads the rest.
  `/ports/minecraft/<manifest>/sounds/<pack>/<path>.ogg` serves its files (`soundPackFile`, cached for good; the
  version's library rules as its page), Chrome decodes the Ogg Vorbis itself. The map's 26.1 version (`sounds.mjs map`,
  "Built from its sources"): each sound event's protocol id from the client's minecraft-data (`pc/26.1/sounds.json`, id
  − 1: checked against the vanilla 26.1 server's registries report for all 1902 events — its 1.20.4 ids, by contrast,
  start at 0), its variants from 26.1's `sounds.json` as `volume;file;weight;attenuation distance[;pitch[;via]]`, an
  event that names another (`type: event`: a mob head's note block, a parrot's imitations, the creative music) replaced
  by that one's variants as the game resolves them, each marked (`via`) with the entry it came through — the game draws
  that entry, then the variant ("Every sound routed as the game routes it", below) —; the events sent only by name
  (`entity.chicken_picky.step`) without an id. The client (`src-patches/0004-sound-core.patch`): the map of its version, else the newest one before it (1.20.4
  takes 1.20.3's, 1.16.5 1.16.2's, 1.12.2 1.12's; never the empty 1.8 one; no more "No exact sound ID mappings" notice);
  the server's sounds by id (`sound_effect`, `entity_sound_effect` — at the entity — from 1.19.3 a holder whose id is
  already the registry's), those given by name through mineflayer's `soundEffectHeard` (never twice), `minecraft:` names
  found, the variants' own pitch, the older maps' event references resolved at load (one naming no event dropped, as the
  game draws it with no weight), the burp after eating once (the client plays it, the game's server sends it to the
  eater too); each file fetched once (a second play of a file still loading waits for it; a sound later than 1.5 s after
  its event is not played then, its file kept), the common ones (steps, digging, hurt, pick-up) fetched ahead at low
  priority 10 s after joining; only the renderer on the page's thread (its worker one plays no sound from a place in the
  world; a player who chose it gets the other). A sound following its entity and the packet's seed choosing the variant:
  "Every sound routed as the game routes it"; `stop_sound`, the sources' volumes and music: "Music and the sound mixer",
  below. Checked 2026-12-10
  on FC2M2 with two guests (one at 26.1, one at 1.21.4; then both at 26.1, one on an 85 KB/s link from its arrival in
  the world): the server's sounds named right in both versions (sheep and chicken steps and calls, a skeleton's shots, a
  happy ghast — a ghast at 1.21.4, ViaBackwards' stand-in —, the other guest's steps), every one played, the guest's own
  steps, music; every sound file from this site, answered 200, no outside request; on the slow link 63 files fetched in
  374 ms (median), 631 ms at most: none played late.
- **The player's own sounds** (`src-patches/0028-gameplay-sounds.patch`, 2026-12-11) are the ones the game's client
  plays itself — a server leaves the player out of them — ported from Minecraft 26.1's: steps by the distance walked
  (`Entity.moveDist`, 0.6 per block, 3D on a ladder or vine; none sneaking on the ground, flying or riding: ~2.6 a
  second walking, ~3.4 sprinting, every heading), from the block under the feet as the game finds it (the supporting
  block, a fence's top, a carpet or snow layer heard over a muffled step of the block below, a lily pad or petals
  instead of it, amethyst chiming), at 0.15 of the block's volume; swimming strokes on the same count (swimming as the
  physics' updateSwimming sets it); placing a block (its place sound, (v+1)/2 and pitch × 0.8, at its centre); a mining
  hit every 4 ticks ((v+1)/8, pitch × 0.5; not in creative nor for a block broken at once); breaking at (v+1)/2 and
  pitch × 0.8; landings with fall damage (small up to 4, big over; the block's fall sound; hay, beds, slime, honey,
  pointed dripstone, powder snow; safe_fall_distance and fall_damage_multiplier read; none under Slow Falling or
  Levitation, which forget the fall as the server does); the hurt sound by the damage type the server's registry gives
  (burning, drowning, freezing, berry bush, thorns; pitch 1 ± 0.2); pick-ups by anyone near (the pop at 0.2, the
  experience ding at 0.1, the item flying to its collector — the player's model in third person — for 3 ticks as the
  game's ItemPickupParticle, the renderer's patch; an experience orb stays drawn while a copy of it flies, as the game
  absorbs a merged orb one at a time and keeps it until the server removes it); the totem; the arrow-hit, pufferfish and
  elder guardian game events; eating and drinking at the game's random volume and pitch; a sound played without a
  position with its variant's volume and pitch; the interface click at 0.25. Each block's sound type is the game's own
  table (`src/sounds/blockSounds.json` of the patch: every block's step, break, place, hit and fall events, volume and
  pitch, and the tags its steps read), read from the vanilla server jar of `lock.json` `server` by `node
  tools/minecraft/block-sounds.mjs --out <file>` (with `DumpBlockSounds.java`, Java 25: the jar's own bootstrap and data
  pack) and checked by `lock.json` `client.blockSounds` (`--check <file>`); an older client version whose map lacks a
  newer event gets the older group's (iron → metal, cherry wood → wood), else stone's. Space Squid (single player for
  guests) no longer sends the placer its own place sound nor a pick-up pop of its own (its dependency patch). Checked
  2026-12-11 on a scratch vanilla 26.1.2 server (RCON): sand, wool and carpet steps (2.4 a second walking, 3.5
  sprinting), placing and mining oak planks (16 hits, the break), an item and an orb picked up (the flight, then the
  entity gone), a 10-block fall (big fall, stone's fall sound, the hurt sound), an `on_fire` damage (the burning hurt
  sound), a totem, a portal; then a 12-block fall under Slow Falling (no sound, no damage; without it the big fall and
  the damage), a merged orb (`Count:4`) absorbed in four takes (four copies flying, the orb drawn until the server's
  removal), an item picked up in third person (its flight aimed at the player's model, 0.81 over its feet), a sprint in
  deep water (the physics' swimming set: strokes, no steps).
- **Level events, jukeboxes and explosions** (`src-patches/0041-level-events-explosions.patch`, 2026-12-11, the client's
  `src/sounds/levelEventSounds.ts` and `jukebox.ts`): the server's level events (`world_event`) sound as the game's
  client plays them — its `LevelEventHandler` of 26.1, read in the client jar, its sounds, volumes and random pitches
  copied: dispensers (fail and launch at pitch 1.2), fire put out, ghasts, blazes, withers, zombies at doors, anvils
  (used, broken, landing at 0.3), the portal's travel (the player's own, 0.25), chorus, brewing, phantoms, conversions,
  grindstone, lectern, smithing table, dripstone, crafter, wind charge, composter, lava, redstone torch, end portal
  frame, bone meal, splash potions, dragon fireball, end gateway, dragon growl, wax, sculk, shrieker, brushing, trial
  spawners and vaults (heard distance / 40 s late past 10 blocks, `distanceDelay`) — at the block's centre; the global
  ones (a wither spawning, a dragon dying, an end portal opening) two blocks from the camera towards the event; the
  doors' and gates' events of 1.19 and before for the older client versions. 2001 (a block broken) stays
  `botSoundSystem.ts`'s; the events' particles are the particles module's. Honeycomb: the server sends 3003 to everyone
  but the player who waxes, whose client plays it itself as it predicts the use ("Using a block"); from 26.3, 3003 is
  the wax's particles only and the honeycomb's sound comes apart (silent here). A jukebox's song (1010) is the server's
  `jukebox_song` registry entry the event's data indexes (`registry_data`, kept from the configuration; before 1.21 the
  disc's item id): its sound event streams from its file as it downloads (the game streams discs; an `<audio>` element
  through the renderer's listener, panner and volume, `ThreeJsSound.playStreamingSound` of the renderer's patch — a disc
  is 0.6 to 2.9 MB, decoded whole it would be ~70 MB and minutes late on a slow link) at the block's centre, volume 4
  (heard to 64 blocks), in the mixer as a record (the Jukebox/Note Blocks slider, `stop_sound`: the song's tag, from
  `src-patches/0043-music-mixer.patch`); "Lecture en cours : C418 - cat" (`record.nowPlaying` with the song's
  description, the game's French) over the hotbar in the game's cycling colours (`Gui`'s `hsvToArgb(t / 50, 0.7, 0.6)`,
  3 s); 1011, the jukebox replaced, the world left or changed stop it. An explosion sounds its packet's sound (else
  `entity.generic.explode`: before 1.20.3, Space Squid) at volume 4, pitch (1 + (r − r) × 0.2) × 0.7, at its centre
  (26.3: only when the packet's `playSound` says so). Not done: parrots dancing near a playing jukebox, jukeboxes in
  Space Squid (it has none). Checked 2026-12-11 on a scratch vanilla 26.1.2 server (dev server, RCON): a dispenser's
  fail and launch, a falling anvil, bone meal, a disc in and out of a jukebox (streamed with a range request, "Lecture
  en cours : C418 - cat" in changing colours, stopped on 1011), honeycomb on a copper block (heard once), TNT — each
  with the game's sound, volume and pitch, no outside request.
- **The ambient soundscape** (2026-12-11, the client's `src/sounds/soundscape.ts` and its modules,
  `src-patches/0042-ambient-soundscape.patch`) is what the game's client plays by itself, ticked with the game
  (mineflayer's `physicsTick`, 20 a second), its algorithms read from the decompiled 26.1 client (LocalPlayer's ambient
  sound handlers, `ClientLevel.animateTick`, the blocks' and fluids' `animateTick`, the tickable sound instances):
  - ambience (`ambientSounds.ts`, `ambientSettings.ts`): the biome's loop, faded over 40 ticks when it changes (the
    Nether's five biomes), its additions (a chance a tick), its mood sound — the cave sounds — by vanilla's moodiness (a
    block drawn near the eyes each tick: sky light lowers it, darkness raises it by 1/6000: 5 minutes); the settings
    from the server's registries — 26.x the `audio/ambient_sounds` environment attribute of the biome, else of its
    dimension type (read from the configuration's `registry_data`, which prismarine-registry does not keep: the
    Overworld's and the End's cave mood, none in the Nether), before 1.21.11 the biome's effects —, else 26.1's own
    values. The light it reads is the renderer's (its client light engine relights the blocks that change, as the game's
    client does: the server sends light only for the chunks at the edge of the view, so mineflayer's copy goes stale
    where blocks changed — a sealed room still read sky light 15 there). Under water: the game's loop (a new one at each
    dive, +1 a tick in the water, −2 out of it) and its additions (0.01, 0.001, 0.0001 a tick, cut when the camera
    leaves the water); a bubble column's sound when the player enters one.
  - blocks (`blockAmbientSounds.ts`): the game's draw, 667 blocks within 16 and 667 within 32 every tick (a triangular
    draw around the player), a table per state id: fire, lava open above, flowing water, nether portals, lit furnaces,
    blast furnaces and smokers, lit campfires, lit candles (each flame), charged respawn anchors, bubble columns, the
    desert's sand (sand on all four sides 8 blocks away), dead bushes and dry grass on sand or terracotta, firefly
    bushes and creaking hearts at night in the Overworld, open eyeblossoms, pale hanging moss, dried ghasts; trial
    spawners and vaults, block entities the client ticks (those of the chunks around; a vault hums unless inactive).
    Since the particles-ambient-and-options package, the blocks are those of the one draw shared with the particles
    (`src/animateTick.ts`), poplar leaves and wet potent sulfur (26.3) are heard too, and the sounds that come with a
    particle are the particles' (`particles/ambient.ts`): a lava pop with its ember, a candle's crackle with its smoke,
    the drops of pointed dripstone and beehives where their particle lands (the soundscape's own simulation of the drop
    is gone).
  - entities (`entityLoopSounds.ts`): minecarts rolling, the player's ride (in a minecart, under water or not; a happy
    ghast; a nautilus), bees (angry or not, babies higher), the elytra's wind, a guardian's beam charging (entity event
    21), a sniffer digging (event 63); an entity's speed is its movement over the last 6 ticks (the server's updates
    come every few ticks).
  - The sounds that last (`soundLoops.ts`) play through the renderer's audio listener and scene origin, as its one-shot
    sounds (no renderer patch): decoded once and looped without a gap (a decoded file freed 30 s after its last use),
    audio nodes only while the sound is in range and above 0 (a bee farm far away costs nothing); the one-shot ones go
    through the game's sound path (`playGeneralSound`: muting, the files, the subtitles). `window.soundscape`: its
    state, its cost, `stop(key, category)` for a server's `stop_sound`.
  - Checked 2026-12-11 on a scratch vanilla 26.1.2 server (one guest, RCON for the setup): fire, a campfire, candles,
    lava and flowing water heard at the game's rates (a 4-candle candle 3 blocks away: 50 sounds in 20 s, as the draw
    predicts); a minecart rolling by and bees, their loops playing; the underwater loop at full volume after 2 s; in a
    sealed stone room the mood rose by 1/6000 a tick exactly (0 outdoors by day); the Nether's loop (nether_wastes, from
    the server's attribute) and an addition; a bubble column entered, a guardian's beam, a ridden minecart's sounds;
    0.21 to 0.26 ms of the page's thread a tick (10 ms once at most), no outside request. Not checked in a browser: a
    whole elytra glide (the test's glide was not confirmed by the server: the sound started and stopped with it), a
    sniffer digging, the desert's and the pale garden's sounds, trial spawners and vaults.
  - The categories' volumes and the server's `stop_sound` reach the lasting sounds ("Music and the sound mixer"), their
    subtitles and the listener at the camera: "Every sound routed as the game routes it". Not done: the vault's display
    item (its state stands for it).
- **Music and the sound mixer** (2026-12-11, `src-patches/0043-music-mixer.patch`, with a change of the dependency
  minecraft-renderer, `src/three/threeJsSound.ts`) are the game's, read in its 26.3 classes (`MusicManager`,
  `Minecraft.getSituationalMusic`, `SoundEngine`, `SoundOptionsScreen`, `NowPlayingToast`):
  - **Music** (`src/sounds/musicManager.ts`: the game's rules, no browser; `musicSystem.ts`: the page's side) plays
    from the page's start: the title screen's (`music.menu`) 5 s after it opens, then 1-30 s between tracks; in a
    world, the `audio/background_music` attribute where the camera is — the biome's when it sets one, else the
    dimension's — from the server's registries (a 26.1 server sends their attributes; a data pack's biomes too), else
    the game's 26.1 data by name, with its underwater and creative variants; the dragon's in the End while a boss bar
    asks for boss music. A random 10-20 minutes between tracks (the End: 5-20), shortened by Music Frequency (Frequent:
    10 minutes at most, Constant: 5 s): the client started one about every 30 s. Music that replaces another (the title
    screen's, the End's, the dragon's) stops it and starts within half its minimum delay; the title screen's track goes
    on into the world (then, as in the game, the next one within 30 s); another dimension stops the track (the game's
    respawn does); the pale garden's music volume 0 fades it out (the game's fade, tick by tick). An older version plays
    what it had (the Nether's one music before 1.16, the game's before the biomes' own; the warped forest's, empty in
    26.1, is silence as in the game). A track is streamed — an audio element into the page's audio context: it plays
    while it downloads, one at a time, nothing decoded kept (each track stayed decoded for the session, 60-70 MB of PCM,
    and several downloaded at once on a thin link) —, from this site; it starts once the page may play sounds (the
    player's click on Play does it). `stop_sound` and a Music slider at 0 really stop it.
  - **Music & Sounds** (Options > Music & Sounds): the game's rows in its order — Master Volume, Music, Jukebox/Note
    Blocks, Weather, Blocks, Hostile Mobs, Friendly Mobs, Players, Ambient/Environment, Narrator/Voice, UI (each 100 %,
    OFF at 0; the client's Music switch is the Music slider's 0 now), Device (the browser's audio outputs, `setSinkId`
    on the page's and the world's audio contexts; named only once a microphone was allowed), Directional Audio (off by
    default: plain stereo panning, the game's — three.js panned every sound with HRTF —; on: HRTF; voice chat follows
    it), Music Frequency, Music Toast (Never by default; else the track's title, "C418 - Sweden", at the top left for 5
    s when it starts and all the time on the pause screen). Their language file's keys are beside them for the screen's
    translation (`gameOptionText`, as Controls' rows). Closed Captions: "Closed captions" below.
  - **The mixer** (`src/sounds/soundMixer.ts`): each sound has its source — the server's (`sound_effect`,
    `entity_sound_effect`, `named_sound_effect`), else the game's for the client's own (the player's steps, hurt and
    eating `player`, breaking and doors `block`, a firework `neutral`, going under water `ambient`, the interface's
    clicks `ui`) — and the game's gain: its volume (0-1) × its source's and the master volume; a source at 0 stops its
    sounds, a slider moved changes the sounds playing. `stop_sound` stops what it names — a source, a sound event, both,
    or everything —, in the world (the renderer's `stopSounds`, a sound still loading included) and not (music too).
  - Checked 2026-12-11 (a dev build; a scratch vanilla 26.1.2 server, flat, commands by RCON; headless Chromium): the
    title screen's music from this site and the same track into the world; `/stopsound … music` stopped it; Hostile
    Mobs at 30 %: a zombie's sound at 0.3 of its gain, a cow's at 1, both panned `equalpower`, HRTF with Directional
    Audio; a record (`music_disc.cat`, positional) stopped by source and by name; teleported to the Nether, its music
    (`music.nether.nether_wastes`) 5.7 s after Music Frequency went to Constant, with its toast; `/stopsound` stopped
    everything; no page error, no request outside the site. Unit test: `src/sounds/musicManager.test.ts` (the delays,
    replacing, the fade, the situational music).
- **Closed captions** (2026-12-11, `src-patches/0062-closed-captions.patch`): the game's subtitles of its sounds, as its
  `SubtitleOverlay`. The option is the game's Closed Captions (`options.showSubtitles`, "Sous-titres" in French, off),
  a row of the settings' Audio tab (the game also has it in Accessibility, a screen the client has not). The subtitle of
  each sound event is its `subtitle` in 26.1's `sounds.json`, a language key; many events share one: every step sound's
  is `subtitles.block.generic.footsteps`. `sounds.mjs map` writes them into `sounds.js` (`allSoundsSubtitles`: 1804
  events, 8 KB brotli, the key without its `subtitles.`, '' for `subtitles.<event>`); 26.1's are used for every client
  version. A resource pack's `sounds.json` gives its own events their subtitle, and one it replaces (`replace`) its own,
  as the game registers them. The text is the player's language through `gameText`: the release's `fr_fr.json`, else
  minecraft-data's English; a key the game's files lack shows as the key, as in the game
  (`subtitles.entity.baby_chicken.hurt` in 26.1). Every sound the client plays (`playGeneralSound`: the server's, by id
  or by name, at an entity, and the client's own steps, hurt, swimming, block breaking) tells the overlay before any
  volume is read: a muted sound is captioned too, master volume 0 included, as the game tells its listeners first.
  A sound without a place, such as the player's own, is captioned where the player is, as the game plays it at its
  entity. An event the client does not play (unknown, or without a sound) is not captioned.
  The overlay (`src/react/SubtitlesOverlay.tsx`, `src/sounds/subtitles.ts`) is drawn in GUI pixels, the game's
  measurements. It has one 10 px line per subtitle, the oldest at the bottom: the first line's bottom is 30 px above the
  screen's, the box 1 px from its right edge, black at 80 %. All lines are as wide as the widest text plus 9 px a side
  for the arrows, and the text is centred. A sound played again refreshes its line and adds its new place; a place lasts
  3 s after its last play, a line keeps its row and the reach of the sound that made it first (the game never drops one).
  The place used is the line's most recent one within the sound's reach of the camera (Subtitle.getBestSubtitleCandidate;
  its only one if it has one): its age fades the text from white to the game's 75/255 grey (a CSS animation, no render
  per frame; a lasting sound's line stays white its first 0.5 s). A line is shown only while that place is within the
  sound's reach, max(volume, 1) × its attenuation distance (any distance for a sound without attenuation). When the
  sound is not in front of the camera (cosine with the look direction ≤ 0.5), a '<' or '>' at the box's edge shows its
  side, from the camera's right vector. The listener is the camera itself ("Every sound routed as the game routes it"):
  in the third person behind the player, or in front looking back. The lines follow the camera at 20 updates a second.
  They are hidden with the rest of the HUD (F1), and `disabledUiParts` `subtitles` turns them off. Not done: the game's
  Notification Time (accessibility, the 3 s multiplier) and Text Background Opacity, which the client has not; older
  versions' own subtitle keys for events 26.1 renamed (1.12.2's `entity.zombie_pigman.*` show nothing). Jukebox songs
  have no subtitle in the game's `sounds.json` (the "Now Playing" line stands for it). Checked 2026-12-11 on FC2M2 with a French guest at 26.1, turning the option on from its switch, with
  sounds given to the client as the server's packets: "Grognement de zombie >" behind and to the right, "Cliquetis de
  squelette" with '<' behind and to the left, "Sifflement de Creeper" in front without an arrow. A sound played twice
  stays one line, and a sound played at master volume 0 is captioned ("Zombie blessé"). A bell 4 blocks to the right
  reads "Cloche qui sonne >" and fades from white through grey; an anvil 40 blocks away (reach 16) is not captioned.
  Lines leave after 3 s, and with the option off nothing is drawn. The server's own sounds were captioned too: sheep, a
  happy ghast, a zombie, a wandering trader, blocks breaking, the player's own steps ("Bruits de pas", no arrow) and
  hurt. No request left the site.
- **Every sound routed as the game routes it** (2026-12-11, `src-patches/00NN-audio-routing-leftovers.patch`, read in
  the 26.3 client's `SoundEngine`, `WeighedSoundEvents`, `EntityBoundSoundInstance`, `SubtitleOverlay`, the tickable
  sound instances, `Minecraft.getSituationalMusic`, `WinScreen`, `LivingEntity`/`ZombieVillager.handleEntityEvent`,
  `KineticWeapon` and `InstrumentItem`; no renderer patch):
  - **Seeded variants** (`src/sounds/soundRandom.ts`): a server's `sound_effect` and `entity_sound_effect` carry a seed,
    and the variant is drawn with `RandomSource.create(seed)` — java.util.Random's generator, the renderer's
    BigInt-free `JavaRandom` — as `WeighedSoundEvents.getSound` draws it: an entry by its weight, an event the list
    names (its variants marked `via` in the map, `sounds.mjs`) as one entry of their total weight, then its variant with
    the same random. Every player hears the variant every other player hears. The seed comes in every form a packet
    gives it (protodef's `[high, low]`, a bigint, digits), also for a sound given by name (`/playsound`: mineflayer's
    `soundEffectHeard`, the packet's seed kept beside its source). The client's own sounds stay unseeded. A resource
    pack's entries are drawn by their weights too (an event's entry by that event's total). Space Squid (single player,
    and its LAN guests) sends a random seed with each sound, one for every player who hears it, as the game's
    `Level.playSound` (`threadSafeRandom.nextLong()`; its dependency patch: it sent 0, every play of an event the same
    file). Unit test: `src/sounds/soundRandom.test.ts` (java.util.Random's own picks for six seeds).
  - **Sounds that follow their entity** (`entityBoundSounds.ts`, EntityBoundSoundInstance): an `entity_sound_effect` —
    a Riptide launch with its player, another player's goat horn, a goat's ram — plays through the soundscape's lasting
    sounds at the entity's feet every tick, and stops once the entity is removed from the world (a respawn replaces the
    player, a dimension change all of them) or goes silent; a silent entity's are not played nor captioned. The client's
    own, with no packet: the player's goat horn when its use starts (its instrument's sound, range / 16, the record
    source; the server leaves the player out of the sound it sends the others), a spear's kinetic hit (entity event 2,
    1.21.11+: the hit sound of the kinetic_weapon component of the item the entity uses — its stack's, else the spears'
    own `item.spear[_wood].hit` —, at most once in 10 ticks per entity). A zombie villager's cure starting (entity
    event 16) plays `entity.zombie_villager.cure` at its eyes, volume 1-2, pitch 0.3-1.0 (`entityEventSounds.ts`).
  - **Lasting sounds** (`soundLoops.ts`): each is captioned when it starts (where the game's instance is then: 0 0 0 for
    those its constructor does not place — a guardian's beam, the elytra —), a looped one again every 10 ticks while its
    volume is above 0 (SoundEngine.tickInGameSound): "Bourdonnement d'abeille", "Wagonnet qui roule"… A sound that ends by
    itself starts once its file is there wherever it is (heard as it comes in range), unless its volume is 0 then. The
    elytra's wind is at the player (attenuated: heard from the camera), a ride's sounds at the mount and following it
    without attenuation (RidingEntitySoundInstance's tick places it, except while it is the other medium's sound — the
    underwater one above water, or the reverse —, held at its lowest volume), as the game's instances. A stopped loop
    (`stop_sound`, a source's volume) is not started again by its owner. A jukebox's disc does not start while the Jukebox/Note Blocks slider (or the master volume) is at 0.
  - **The camera is the listener** (`soundListener.ts`): the renderer's audio listener rides its camera, and what
    measures from the listener reads the camera's place and look from its world matrix — the closed captions' reach and
    arrows (behind the player in the third person, reversed in the front view), the rain's columns and sounds
    (WeatherEffectRenderer.tickRainParticles: around the camera), the music's biome and the lasting sounds' range (the
    player's eyes until the renderer has placed its camera, after a world change too).
  - **Credits music**: while the End Poem shows (`gameEventsState.winScreen`), `music.credits` replaces the track at full
    volume (WinScreen.getBackgroundMusic); closing it stops it, the next track after the situation's delay
    (WinScreen.removed).
  - Kept apart from 26.3 on purpose: a source turned down to 0 stops its sounds (26.3 leaves them playing silently, so a
    disc or a track comes back when the slider goes up): stopping spares a slow link a stream nobody hears. The lasting
    sounds that end by themselves (a sound bound to its entity, the sniffer's digging, the underwater additions) end the
    same way, as the client's other one-off sounds.
  - Checked 2026-12-11 in a browser (a dev build, French guest, a scratch vanilla 26.3 server, flat, RCON; one run):
    twelve `/playsound` seeds (`entity.zombie.ambient`, `entity.parrot.imitate.zombie`) drew the variants java.util.Random
    draws for them, the parrot's after its entry's draw (`say2 say3 say1 say1 say1 say2`, `say2 say3 say3 say1 say2
    say2`); a 7.5 s goat horn sound bound to a pig followed it (3.5 → 9.5 −3.5), `/stopsound @p record` and the pig's
    removal ended it; a jukebox's disc stopped by Records at 0 and by `/stopsound @p record`, not started at 0; the
    underwater loop and its additions stopped by `/stopsound @p ambient` and not started again under water; captions:
    a zombie behind-left read "<Grognement de zombie" in first person and no arrow from the third-person camera behind
    (in view), a sound ahead of the player no arrow in the front view, one east of the front camera '<'; the credits
    music while the End Poem showed, stopped when it closed (next delay 21586 ticks); the player's goat horn
    (`item.goat_horn.sound.3`, "feel") following the player across a teleport; two kinetic hits in a tick heard once
    ("Impact de lance"); a cure at the zombie villager's eyes (y + 1.74, hostile; "Zombie-villageois qui s'agite"); no
    page error, no outside request. Space Squid's seeds, the same day: in a browser single player (a new superflat
    world, French guest), 14 sounds of its own (`serv.playSound`, `player.playSound`) came with 14 different seeds, and
    ten `entity.zombie.ambient` drew `say1 say3 say2 say2 say2 say1 say1 say1 say2 say2`, java.util.Random's picks for
    their seeds; a Node run of the tree's Space Squid (joined in memory as `squid-check.mjs` does) likewise, its
    packet serialized and parsed by the protocol as a LAN guest's connection gets it, the seed unchanged.
    Not checked in a browser: a real Riptide or another player's horn (the same path as the injected entity sound), the
    rain's centre (8 rain sounds in 8 s: too few to tell the camera's 4 blocks), the lasting sounds' captions every 10
    ticks (a minecart, bees, the elytra).
- **Single player** is the client's local server, Space Squid (`@zardoy/flying-squid` 0.0.141, 1.21.4), in the page — a
  signed-in player's own worlds run on the game's server instead ("Private worlds"). Orthros'
  `src-patches/0008-squid-blocking-fixes.patch` (2026-12-10: dependency patches of `@zardoy/flying-squid`,
  prismarine-windows, browserfs and minecraft-inventory, and the client's sources) makes it play as the game does where
  it stopped a survival game: the inventory's 2x2 crafting is the server's (the client only showed a result the server
  never had: planks vanished, no crafting table could be made; the client's own workaround is gone) — the result follows
  the grid, taking it uses one of each ingredient, a shift-click crafts while the ingredients last and the inventory
  takes it (the rest thrown), the result is sent after any click in the grid (mineflayer waits for it); a shaped recipe
  matches wherever it is in the grid, or mirrored (it matched only touching the grid's bottom row: sticks or a crafting
  table at the top of a crafting table's grid made nothing); every click mode is the server's too (prismarine-windows,
  which mineflayer also predicts with: shift-click by the game's quickMoveStack rules — inventory ↔ hotbar, armour to
  its slot, a chest's stacks backwards into the inventory, a crafting table's into its grid first —, number keys and F —
  the off-hand, button 40, also mapped in the inventory library —, a drag sharing a stack or one each, a double click
  gathering a stack, the creative middle click, Q and Ctrl+Q over a slot, a click outside the window throwing the
  cursor); closing a window gives its cursor and its grid back (or throws them); after each click the server sends again
  whatever differs from the client's prediction, the cursor with it (no ghost item); an item thrown flies from the eyes
  and is picked up whole — its count, its enchantments, name and damage (before: one item, a plain one) —, as much as
  the inventory takes; a chest's stack moved into the inventory is no longer kept in both; no limit of 100 entities on
  the game's own drops and spawns; no 16 ender pearls for a new survival player; the hardcore flag is the world's (it
  was any survival player's); a Nether portal links within 16 blocks in the Nether and 128 in the Overworld (it was the
  reverse), the closest in 3D, a new one along the entrance's axis, and a portal whose frame is broken goes out.
  BrowserFS creates a folder with its missing parents (`mkdir {recursive: true}`; it failed without calling back, so a
  new world's Nether and End were never stored and the first trip there hung) and passes a missing folder's error on.
  The Game Menu pauses the game in a world not opened to others (`src/singleplayerPause.ts`: no tick — mobs, time,
  furnaces —, the deadlines of the server's modules moved on by the pause, the player's physics off) and saves it, as
  the game does. Single player plays with the name chosen on the page (client-patch.js gives the client
  `?setting=localUsername:"<name>"`, which it locks; a world played as `wanderer` before keeps its player). The worldgen
  datapack the client's build downloads by default (Terralith, `gendata-ext.zip`, a third-party pack layered on every
  new world) is not shipped (`GENDATA_EXT_URL=off` in the build's container) nor served (the server answers 404, for the
  releases that have it): single player generates the game's own terrain — a world made before keeps its explored land,
  new land is the game's. Checked without a browser by `node tools/minecraft/squid-check.mjs <client tree>` (Space Squid
  and a mineflayer bot of a built tree joined in memory as in the page, ~10 s; it fails on a tree without the patches),
  and in a browser (2026-12-10, SwiftShader: a survival world created from the main menu in 19 s, its player named as on
  the page, not hardcore, no pearls; the Game Menu: 0 ticks and a zombie unmoved for 2 s, ticking again once closed;
  `/mv tp nether` stored four `DIM-1/region/r.*.mca` files; the client's look for `gendata-ext.zip` answered 404, no
  page error). Not done: items and mobs through portals, item stacks merging on the ground, the game's other windows'
  own rules (furnace, anvil…), F3+Esc; an effect's remaining time shown by the client keeps counting during a pause (the
  server's is held). Its saves, the "Saving world" indicator and Save and Quit: "Saving and leaving a browser world".
- **Saving and leaving a browser world** as the game's single player does (`src-patches/00NN-squid-session-and-autosave.patch`,
  2026-12-11: the client's `src/localWorldSession.ts`, `src/react/SavingIndicator.tsx`, dependency patches of
  `@zardoy/flying-squid`, minecraft-renderer and mcraft-fun-mineflayer; read in the 26.3 client jar with javap:
  `MinecraftServer` tickServer, autoSave, computeNextAutosaveInterval and saveEverything, `IntegratedServer.tickServer`,
  `Hud` tickAutosaveIndicator and extractSavingIndicator, `Minecraft.disconnectWithSavingScreen`, `LevelLoadingScreen`,
  `WorldOpenFlows`, `CreateWorldScreen`, `VideoSettingsScreen`):
  - *Saves*: Space Squid's `saveEverything` (`modules/world.js`) writes level.dat, then the single player's own player in
    it, every player, the portals, the players' stores and every world's changed chunks, one save at a time (the client
    wrote level.dat twice at once). The game's autosave every 6000 ticks of the server (5 minutes; a paused game counts
    none), and saves at the pause (as before), on /save, as the page is hidden or closed (`visibilitychange`,
    `pagehide`: best effort, a closing page does not wait) and at Save and Quit. The client's 2 s autosave option and
    Space Squid's own 60 s clock save are gone. Between saves the world's changed chunks are still written every second
    (prismarine-world) and now its players a second after them or after an inventory change — the browser's stand-in
    for the save the game makes as its window closes: a page closed without leaving the world brings back a block mined
    and its item in the inventory together (the player's file was written every 60 s, and a load took level.dat's older
    copy). A chunk changed while its world's flush was being written stays queued (prismarine-world emptied the queue
    after its writes; each world's flushes now run one after the other). A player still logging in, or a LAN guest
    leaving during its join, is not saved (its inventory was written empty).
  - *The indicator*: "Saving world" ("Sauvegarde du monde...") at the bottom right while a save runs — 5 GUI pixels from
    the right, its 9-pixel line 5 above the bottom, white with its shadow, its alpha going a fifth of the way to 1 each
    tick (50 ms) while saving and back to 0 after, over the screens too (the pause saves). Its option Autosave Indicator
    (`showAutosaveIndicator`, on) is in Video Settings > Preferences, where 26.3 has it. No backdrop (Background for Chat
    Only, the game's default, is not an option of this client yet).
  - *Save and Quit to Title*, and the death screen's Title Screen, no longer reload the page (`connectionExits.leave`
    takes the world's `stop`): the game's "Saving world" screen while the server pauses, saves and quits — its players
    let go, its timers and its world generator's workers stopped (each world left a worker pool running), its last
    chunks written —, then the title screen; another world opens in the same page. Space Squid's quit never ended (an
    in-memory connection ends at once, before its end was awaited; the client's `LocalServer.close` never said closed).
    What kept a left world in memory is let go of: Space Squid's list of every server it started (`modules/log.js`), the
    packet viewer plugin's timer and exit hook (mcraft-fun-mineflayer), the renderer's entity listeners on its resources
    manager, the session's own listeners (index.ts `sessionDisposers`), the in-memory connection's ends; the stopped
    server's and the bot's chunks are emptied, since a few references to them remain (the last bot's controls, the
    first bot's mouse getter, errors' stacks). A message the renderer had queued for its workers is dropped once they
    are gone (it threw after each quit).
  - *The loading screen* of a browser world says the game's texts in the vanilla layout (a plain bar, no percentage, step
    or client details: `src/loadingProgress.ts`, AppStatusProvider): "Préparation de la création du monde..." for a
    world made now, "Lecture des données du monde..." otherwise, "Préparation des ressources..." while the world
    generator gets ready, then "Chargement du terrain..." (26.3's `LevelLoadingScreen` says `multiplayer.downloadingTerrain`;
    "Preparing spawn area" goes only to its server's log) — from the start, what the client loads first included.
  - *Persistent storage* is asked when a world kept in the browser opens: play.js's `window.orthrosStorage` (the shared
    `storage-persist.js`), the browser's own `persist()` outside Orthros.
  - Checked by `squid-check.mjs` (the autosave after its ticks and none while paused; a page closed after a change, both
    back; the server's quit ending at once) and in a browser (2026-12-11, SwiftShader, dev server, four runs): a world
    created in 18 s, its loading screen "Préparation de la création du monde..." then "Chargement du terrain..."; the
    autosave said at the bottom right (10 CSS px at GUI scale 2), until 1.4 s after it ended; the page closed after two
    changes, the world opened again with both; three Save and Quit in the same page, each "Sauvegarde du monde..." then
    the title screen without a reload, 5 workers in the world and 0 after each; storage persistence asked (headless
    Chromium refuses it). Not done: the LevelLoadingScreen's chunk map; the JS heap after each quit still grows by about
    8 MB in headless Chromium under DevTools (126, 135, 142 MB), though its snapshot after the third quit holds 16 chunk
    columns in all (not the left worlds).
- **Single player survival** (`src-patches/0063-squid-survival-basics.patch`: the dependency patch of
  `@zardoy/flying-squid` — its new `modules/food.js`, `death.js`, `breath.js`, `lib/damageTypes.js`,
  `lib/vanillaText.js` and changes to its other modules —, read in the 26.1 server's FoodData, Player, ServerPlayer,
  LivingEntity, ServerLevel, ServerExplosion, damage types and game rules): Space Squid plays a survival game by the
  game's rules where it had none. *Hunger*: exhaustion from sprinting (0.1 a metre on the ground), swimming or walking
  in water (0.01), jumping (0.05, 0.2 sprinting), attacking, being hurt (the damage type's 0.1), breaking a block
  (0.005), healing (6 a heart); past 4 it takes a point of saturation, then of food; a full bar with saturation heals
  every 10 ticks (one heart for 6 saturation), 18 food or more every 80, an empty one starves every 80 (Easy down to 10
  HP, Normal to 1, Hard to death); Peaceful heals and refills; `natural_health_regeneration` off stops the healing.
  *Eating and drinking*: minecraft-data's foods, potions (the registry's order; `potion_contents`' custom effects too),
  milk, honey, as uses of the game's length (32 ticks; dried kelp 16, honey 40) ended by the server (entity event 9) or
  cut short by letting go or another slot, food only when hungry (golden apples, chorus fruit, suspicious stew always),
  the burp, the effects of golden apples, rotten flesh, raw chicken, spider eyes, poisonous potatoes, pufferfish,
  suspicious stew; chorus fruit's teleport, milk clearing the effects, honey curing poison; the bowl, bottle or bucket
  back. *Effects* act, counted in ticks (held by the pause): Regeneration, Poison (never under 1 HP), Wither every 50,
  25, 40 ticks halved by level, Hunger, Saturation, Instant Health and Damage, Absorption's hearts (taken first; a
  reload keeps the hearts left, it refilled them), Health Boost (`max_health`), Strength and Weakness on hits,
  Resistance, Fire Resistance, Slow Falling and Jump Boost against falls; a stronger effect replaces a weaker one;
  `/effect give <targets> <effect> [seconds|infinite] [amplifier] [hideParticles]`, `/effect clear [targets] [effect]`
  (the old form still works; players and mobs only). *Damage* by the game's damage types: the difficulty's scaling of
  mobs' and explosions' (none in Peaceful, halved + 1 in Easy, × 1.5 in Hard), armour with its toughness, the Protection
  enchantments (neither they nor Resistance against starvation: `bypasses_effects`), the `fall_damage`, `fire_damage`,
  `pvp`, `drowning_damage` rules; falls ceil(distance − 3 − Jump Boost) (a move's onGround also read from its 1.21.2+
  flags: a LAN guest's serialized packets have nothing else); air under water (300, one a tick — Respiration, Water
  Breathing —, drowning 2 at −20, back 4 a tick: the client's bubbles); the void (creative too: 4 a tick, which the half
  second of hurt immunity makes 4 every 10 ticks, as the game — no damage type skips that immunity). *Death*: the game's
  message (`death.attack.*`, the attacker or whoever hurt the player within 5 s, `death.fell.*`) on the death screen
  (`death_combat_event`) and, unless `show_death_messages` is off, in the chat; unless `keep_inventory`, the inventory
  thrown around (the cursor and the 2x2 grid with it, Curse of Vanishing destroyed) and 7 experience points a level, 100
  at most, as experience orbs (the game's sizes, drawn to a player within 8 blocks, picked up one every 2 ticks) — a mob
  killed by a player leaves orbs too —; the respawn with full health and food, no effect, no experience without
  `keep_inventory` (in a hardcore world as a spectator); a living player's respawn request ignored. *Explosions*
  (ServerExplosion): rays over a 16×16×16 grid's surface through each block's blast resistance (obsidian stands, bedrock
  and the like never break; it was a sphere of everything), the drops with the explosion decay
  (`mob_explosion_drop_decay`, `block_explosion_drop_decay`), a container's items spilled (whatever `block_drops`),
  entities hurt by how much of them it sees (no longer through walls) and pushed — a player by the explosion packet,
  less with Blast Protection (0.15 a level) —, items and orbs destroyed; a bed outside the overworld explodes (power 5,
  "Intentional Game Design"). *Game rules*: all of 26.1's, typed (true/false or a whole number) with their defaults, by
  their 26.x id (with or without `minecraft:`) or old name, stored as level.dat has them; `/gamerule <rule> [value]`
  answered as the game; `advance_time` (`doDaylightCycle`, now the only switch of the day: a second copy of it was read
  back inverted, then kept a reloaded world's day still once the rule was set again), `advance_weather`, `block_drops`,
  `mob_drops`, `mob_griefing`, `fall_damage`, `fire_damage`, `pvp`, `spawner_blocks_work`, `send_command_feedback`,
  `reduced_debug_info`, `immediate_respawn`, `keep_inventory`, `show_death_messages`, `natural_health_regeneration`,
  `drowning_damage`, `players_sleeping_percentage` act. *Time and weather*: the day time never wraps (it did each day:
  the moon was always full; the client's moon now follows the day count, `src/appViewer.ts`), the game time counts, both
  saved; `/time set day|noon|night|midnight|<time>`, `/time add`, `/time query daytime|gametime|day` (t, s, d units);
  the weather cycle (`weather.js` as `0044-weather.patch` rewrote it — ServerLevel.advanceWeatherCycle, `/weather
  clear|rain|thunder [duration]` — with the game's answers, its state saved in level.dat and read back, and lightning in
  a storm: 1 in 100000 a chunk a tick, 5 damage and fire within 3 blocks, the clients playing its thunder). *Sleeping*:
  by day, too far, obstructed or with monsters near (any monster, endermen too; a zombified piglin only when angry at
  the player), the game's refusal above the hotbar; else the player lies down (`sleeping_pos`: the client's in-bed
  screen and fade) and after 100 ticks the night is skipped to the next morning (the day count goes on), a storm
  cleared; day coming, the bed broken, a hit or Leave Bed wakes him; the count of sleepers only with other players in
  the world, as the game. *Difficulty*: a new world is Normal (the client's default was Peaceful); Peaceful has no
  monster (gone, spawners make none); `/difficulty [peaceful|easy|normal|hard]`; saved in level.dat. *Texts*: joining
  and leaving, the commands' answers (`commands.*`, white: no forced green), refusals (red), the bed's, deaths, as the
  game's translatable components (the client shows them in French); Space Squid's chat now carries a JSON component as
  its NBT form (it sent its JSON source as text). Checked without a browser by `squid-check.mjs` (sprinting drains the
  bar and a full one heals, bread, a potion of regeneration, poison never kills, an explosion, a death — the level event
  after the respawn as after the login, a respawn asked by name as a LAN guest's — and `keep_inventory`, rain, the day
  count and the typed rules after the world is loaded again — the day stopped there, then going on once `advance_time`
  is set again —, air under water; a sprint's moves carrying onGround only in their flags) and in a browser (2026-12-11,
  SwiftShader, fr-FR, a world made from the main menu: Normal on the server and the client; `/gamemode survival`,
  `/effect give @s minecraft:hunger 20 255` — the food bar down to 17 —, `/weather rain` — the client's rain level
  rising —, `/time add 1d` — the moon's phase 0 → 1 — answered in French; `/kill`: the death screen, "CheckSurvie s'est
  fait tuer" in the chat, the 5 diamonds held on the ground, nothing kept; Ressusciter: 20 health and food; no page
  error, no outside request). Not done: TNT, charged creepers and ghast fireballs as explosions (Space Squid has none),
  an explosion's fire; lightning setting blocks on fire, lightning rods, skeleton horses, the biome's precipitation (a
  storm strikes a desert too); splash and lingering potions, tipped arrows; the player's score (`score`: the death
  screen shows its experience); the game's 26.1 world clocks (the client speaks 1.21.4 to Space Squid); the client's
  Create World screen offers no difficulty and starts in creative; the client shows no join message in single player (it
  arrives before the chat listens).
- **Private worlds** (`minecraft.worlds`, optional): a signed-in player's single player runs on Mojang's own dedicated
  server of the game — vanilla: its world generation, mobs, redstone, loot, commands, advancements, saves — instead of
  the client's integrated one (flying-squid, "Space Squid": a partial reimplementation, up to 1.21.6), one JVM per world
  being played, on this machine; the worlds are kept with the Orthros account. A guest (no named account: D173), a game
  outside the player's library, or a moment when Orthros cannot start one keeps the client's own single player, worlds
  in the browser (its second tab).
  - **The server** (`tools/minecraft/install-server.mjs`, `lock.json` `server`): Mojang's `server.jar` of the newest
    release the client speaks natively (26.3, protocol 777, since `src-patches/0065-native-26-3.patch`: joined without a
    protocol translator — the client joins it as 26.3, `clientVersion`: "The versions offered" —, its blocks, items,
    mobs and world generation: sulfur caves, dappled forests…; until 2026-12-11 26.1.2, joined as 26.1: `lock.json`
    `server.earlier`, still installable with `--version 26.1.2` — the tables read in its classes name it), downloaded at
    the install from its pinned address and checked (SHA-1 as Mojang's version manifest gives it, SHA-256, size); the
    bundle's libraries and server extracted into `data/engines/minecraft-server-26.3/`, each checked by the SHA-256
    the bundle lists, run directly (`release.json`: class path, main class, Java 25) — nothing is ever written in the
    release. Closed source under the Minecraft EULA, which each world's `eula.txt` accepts (the owner's agreement to run
    it is to be recorded in DECISIONS.md before the install): never served to browsers (the Orthros server serves
    `/engines/` only for the GoldSrc, OpenMW and re3 releases, and a Minecraft version's `app/` only from its client
    release).
  - **The manager** (`tools/minecraft/worlds.mjs`, unit `tools/minecraft/orthros-minecraft@.service`, instance = the
    manifest; its lifecycle shared with GoldSrc's rooms: `src/server/ports/supervisor.js`): a world's server starts when
    its owner plays it — at most `maxRunning` at once, none while the machine's free memory would fall under 16 GB
    (`heapMB` × 1.5 counted per JVM), one of an account's worlds at a time (another of theirs is stopped, saved, first;
    the room asked again once it is gone) — on the first free port of `ports`, its console (RCON) on that port + 100
    with a new password at each start, both on 127.0.0.1 only. It pauses by itself once nobody is in it
    (`pause-when-empty-seconds=60`) and stops, saved (the console's `stop`), `idleSeconds` without a player, or a minute
    after its player's "Save and Quit to Title". Its files: `$STATE_DIRECTORY/worlds/<account>/<world id>/` —
    `orthros-world.json` (name, settings, owner, last played), the server's files written at each start
    (`server.properties`, `eula.txt`, `whitelist.json`, `ops.json`, the ban lists `banned-players.json` and
    `banned-ips.json` empty) and the game's own world folder `world/` —,
    `/var/lib/private/orthros-minecraft/<manifest>/` under the unit, in the backups (`tools/backup.sh`). An account
    keeps `maxWorlds` worlds in `quotaMB`: no world created nor played (409 `quota`) once its worlds fill it, and a
    world played on past 1.5 × the quota (flights over new land) stopped, saved. The unit's `MemoryMax` must hold
    `maxRunning` × `heapMB` × 1.5 + 512 MB (8G for 4 × 1280 MB): the manager reads its cgroup's limit and starts no more
    JVMs than it holds (`runningFit`; it says so at its start) — over it, the kernel would kill a JVM and its player's
    last minutes. Its control port has no authentication (the unit runs under DynamicUser, its state private; any local
    process could reach it). Measured 2026-12-10 (this machine under a load of 20-30, Java 25; a starting world probed
    every second): a new world's server ready in 11.9 s, its first player in it 3.8 s later; an existing one ready in
    9.1 s; 1.0 GB resident just started, 1.2-1.4 GB with a player (4 worlds at once, ~135 threads each; a fifth refused,
    `full`). A Java AOT cache (JDK 25, `-XX:AOTCache`) was measured and left out: 7.4-8.6 s to the server's "Done"
    against 8.6-8.8 s, for a 68 MB cache and a training run per release. The 26.3 server, measured 2026-12-11 (load
    ~15-20, `heapMB` 1280): a new world ready in 14.2 s, 1.08 GB resident just started, 1.37-1.46 GB with a player
    teleported five times over new land (under the 1.875 GB counted per JVM: 4 × 1280 MB still hold in 8G).
  - **A world of an older release** (its level.dat's `DataVersion` under the server's: every world made before the
    server's version changed, 26.1.2 → 26.3) is upgraded at its next start, never while it runs: the manager first keeps
    a copy of its world folder beside it, the game's backup (`backups/<yyyy-MM-dd_HH-mm-ss>_world.zip`, as
    `LevelStorageAccess.makeWorldBackup` names it, recorded in `orthros-world.json` `backups`), then starts it on the new
    server, which upgrades it as the game opens an older world — its files by the game's file fixer (26.3 has fixes
    after 26.1.2's data version: the game itself asks for a backup before them, `selectWorld.backupQuestion.file_fixing_required`),
    its chunks as they load (DataFixers) —; the loading screen says the game's "Création de la sauvegarde", then "Mise à
    niveau des fichiers du monde", then "Préparation de la zone d'apparition". Every chunk is not upgraded at once (the
    game does not either: that is Optimize World, below) — a big world's start stays short. One copy per state of the
    world: a start that failed or was given up (its level.dat not saved since: the same `DataVersion` and `LastPlayed`
    as its `upgrade` copy's, recorded in `backups`) makes none again; a copy half-written when the manager stopped
    (`backups/*.part`) is deleted at its next start. The copies are out of the
    account's quota (its worlds alone are counted for `quota`), in its margin: an upgrade whose copy would take the
    account's worlds and copies past 1.5 × its quota is refused (409 `room`: "Votre compte n'a plus la place…"; the world
    stays as it was). A world of a newer release than the server's (the manifest's server taken back) is not started
    (409 `newer`, the game's "Rétrograder un monde vers une version antérieure n'est pas pris en charge"). Select World
    shows a world's version as the game does (its level.dat's `Version.Name`), an older one in italics, a newer one in
    red (LevelSummary.createInfo); a world never played shows the server's version (it is made at its first start). Each
    world joins with the version of the server its manager runs (`clientVersion` in each world's view and in the list,
    which the Orthros server passes on — the manifest's only from a manager that does not give it —; an open-to-LAN
    world's guests the same), so a manager with this code still on the older server after the manifest's change is
    joined as that server's version — not a manager from before it (2026-12-11): its list has no `clientVersion`, the
    manifest's is taken (see "A new server version" below for the order). Checked
    2026-12-11 on a scratch manager: a 26.1.2 world (7 diamonds and 13 copper ingots held, the advancement "Âge de
    pierre", a diamond block and a lodestone placed, the player an operator) played again on 26.3: copied (6.7 MB in
    0.3 s), its files upgraded, ready in 10.1 s, joined as 26.3: all of it kept, a 26.3 biome (`sulfur_caves`) found by
    `locate`; a new 26.3 world has sulfur caves 131 blocks from its spawn.
  - **Optimize World** (Edit World's button, as the game's EditWorldScreen; `POST
    /api/minecraft/<manifest>/worlds/<id>/optimize { backup, eraseCache }`): the game's question first
    (BackupConfirmScreen: "Optimisation du monde", its warning, "Effacer les données mises en cache", "Sauvegarder et
    optimiser" — the copy above, kept by Orthros, made first —, "Je sais ce que je fais !", "Annuler"), then the manager
    stops the world if it runs (saved), keeps the copy, and runs its server once with `--forceUpgrade` (and
    `--eraseCache`) — the dedicated server's own WorldUpgrader, every chunk, entity and point of interest upgraded
    before the world loads — and stops it as soon as it has started. The game's OptimizeWorldScreen follows it from the
    server's log: "Optimisation du monde "<name>"", the status ("Comptage des chunks...", "Mise à jour de tous les
    chunks...", "Finalisation..."), the total, the bar (one colour, the overworld's: the log gives one count for all
    dimensions, not each one's, nor the upgraded and skipped chunks apart — "Chunks mis à jour" and "Chunks ignorés" are
    left out), its percentage and "done / total"; back to the world list once done, as the game's. Done only when the
    upgrader logged its end ("World optimization finished after …"): when it fails ("Error upgrading world" — the
    server then starts all the same, as the game's `Main.forceUpgrade` leaves its loop) the screen says the game's
    "Échec ! :(" and stays until Cancel (back to the world list, as the game's); the same when the world's view has no optimization any more (its
    manager restarted meanwhile) or the world is gone. Cancel leaves the
    screen but not the optimization: the dedicated server's upgrader cannot be stopped midway without a risk to the
    world (`--forceUpgrade` runs to its end), so it ends by itself — the world says `busy` (409) to Play until then.
    This browser's worlds have no Optimize World (Space Squid has no upgrader). Checked 2026-12-11 on a scratch manager:
    the world above, running, optimized with a copy and its cache erased — stopped, copied (7.4 MB), 1849 chunks counted
    and upgraded, ready again and stopped in 14.5 s; again after the review's fixes: the stages `backup` (kept while the
    running world stops), `optimize`, then done (1849 / 1849, 13.6 s), and a stand-in server whose upgrader fails (its
    log as 26.3's `Main.forceUpgrade` and `WorldUpgrader` write it: "Error upgrading world", no end line, the server
    started all the same) — `optimizeWorld.stage.failed` from that line on, state `failed` once stopped (it was `done`
    before the fix). An older world's start given up during its upgrade (the manager stopped) then played again: no
    second copy (`--report`: "its copy made already"), upgraded and ready in 11.2 s.
  - **As close to the game's single player as a dedicated server goes** (`serverProperties`): the world's settings from
    the game's own world creation (name, game mode — survival, hardcore, creative —, difficulty, commands, world type —
    default, superflat, large biomes, amplified, single biome (`minecraft:single_biome_surface`: plains) —, seed,
    structures, bonus chest — placed by the console's `place
    feature minecraft:bonus_chest` at the spawn once its player is there: the server keeps no chunk loaded before); no
    spawn protection, no kick for flying, command blocks working; commands ("Allow Commands") = the player an operator
    of level 4 (`ops.json`), else not — anyone made an operator otherwise (Open to LAN's guests, `/op`) gets the
    server's `op-permission-level=2`, the game's gameplay commands, none of the dedicated server's own (`/ban`, `/op`,
    `/whitelist`, `/stop`, `/transfer`: the game's LAN world has none of them); the world's difficulty changed in game
    kept (asked of the console before a stop);
    the pause menu freezes the world's ticks (`tick freeze`, unfrozen when it closes or when nobody is in it), as single
    player pauses. The player is the account's Minecraft name of the page, the only one on the world's `whitelist.json`
    (its offline UUID); an account that changes its name keeps its inventory and progress: its files in `world/players/`
    are moved to the new name's UUID before the start.
  - **The Orthros server** (`minecraftWorlds`, `src/server/ports/minecraft-worlds.js`):
    `/api/minecraft/<manifest>/worlds` for a signed-in named account with the game in its library (401 / 403 otherwise):
    list, create, rename (`PATCH`), delete, play (202 then its state until `running`; 503 `full` or `memory`, 409
    `quota`, `room`, `newer`, `busy`), pause, save (and quit), optimize, export (the world folder as a zip, one at a
    time per world, its saving off while read and on again whatever happens — a download given up stops the zip) — asked of the manager on
    `127.0.0.1:<control>` for that account (`u:<id>`); changes from the page's origin only, one at a time per account.
    The gateway opens a world's address, `w-<world id>.<manifest>:443`, to its owner only, the world running (asked of
    the manager), and its token to the same account; the name the client logs in with is checked as on any server.
  - **The client** (`src-patches/0012-sp-vanilla-server.patch`: `src/orthrosWorlds.ts`,
    `src/react/CreateServerWorld.tsx`, hooks in `SingleplayerProvider`, `CreateWorldProvider`, `Singleplayer`,
    `PauseScreen`, `flyingSquidUtils`): Single player opens on the account's worlds (tab "Vos mondes (Orthros)", the
    browser's beside: "Dans ce navigateur"; whether the account has them is asked again while Orthros could not be
    reached); with no world on either side, the game's Create New World opens by itself as in the game — never while the
    browser keeps worlds, whose tab is the way to them and to playing here when Orthros cannot start a world (`full`,
    `memory`); Create New World is the game's own screen and options; Load World starts the world's server (the loading
    screen shows the game's "Preparing spawn area"), then joins it as a server through the gateway; Edit renames, Export
    downloads the zip, Delete asks the game's question. The session is a private world when the address it joined is one
    (`w-<id>.<manifest>`: a Reconnect keeps it, a server or a browser world joined after it in the page is none): then
    the pause menu freezes it, its last button is "Save and Quit to Title" (the game's label, "The interface"), and
    leaving it (that button, the death screen's "Title Screen") saves it first. Texts from the game's own en_us / fr_fr
    (26.1.2) where it has them (formatted as the game's: `%%` a percent sign), in the client's language setting. The
    page's loading screen says where single player's worlds are kept. Since the 26.3 server (`src-patches/<n>-private-worlds-26-3.patch`):
    a world is joined with its own `clientVersion` (the manager's), the loading screen names an upgrade's stages, Select
    World marks an older or newer world's version, and Edit World has Optimize World (`src/react/OptimizeWorld.tsx`).
  - **Install** (as root): `node tools/minecraft/install-server.mjs` (into `data/engines/`), the `worlds` entry in the
    version's manifest, `install -m 644 tools/minecraft/orthros-minecraft@.service /etc/systemd/system/`, `systemctl
    daemon-reload`, `systemctl enable --now orthros-minecraft@minecraft-survie`, then the Orthros server restarted (it
    reads the new manifest field). **A new server version** (as 26.1.2 → 26.3, 2026-12-11): `tools/backup.sh snapshot -m
    "<why>"` first (the worlds' state), `node tools/minecraft/install-server.mjs` (the new `server`); then — nobody in a
    world: `GET 127.0.0.1:<control>/worlds?owner=…` is per account, the manager's log and `systemctl status` say which
    JVMs run — the manager stopped (`systemctl stop orthros-minecraft@minecraft-survie`: its worlds stopped, saved; the
    page says meanwhile that Orthros' worlds cannot be reached), the manifest's `worlds.server` and
    `worlds.clientVersion` changed (`minecraft-server-26.3`, `26.3`), and the manager started again at once (`systemctl
    start …`: it says at its start its server and how many worlds are of an older version); only then the Orthros
    server restarted with the new client release. In that order a client always joins with the version of the server
    that runs the world: the Orthros server reads the manifest again at each catalog refresh, and a manager from before
    2026-12-11 gives no `clientVersion` of its own — the list's is then the manifest's, so a manifest changed while the
    old manager still runs the older server would have every join refused (the client speaking the new protocol). Once
    the manager gives it (this code), the order no longer matters. Each world is then copied and upgraded at its next
    start, not before.
  - **Not there**: importing a browser world (its zip upload); the world's icon (the integrated server's screenshot);
    the copies (`backups/`) are Orthros' own — no screen lists, downloads or restores them (the game's "Ouvrir le dossier
    des sauvegardes"); a copy is restored by hand (the world stopped: its `world/` replaced by the zip's); the network is
    needed (no offline play in these worlds) and every action has the link's latency.
  - **Check**: `ORTHROS_CHECK_PASSWORD=… tools/with-browser-slot.sh node tools/minecraft/check-worlds.mjs <manifest>
    --account <name> --url <server> [--restart] [--net KB/s] [--distance n] [--terrain]` (an account with no private
    world; its password never on the command line) — no world anywhere: the creation opens by itself; create a creative
    superflat world, play it (the loading screen's text read), dig a block, place one, save and quit, play it again
    (with `--restart`: once its server has stopped), both kept; Edit World's Optimize World ("Je sais ce que je fais !")
    done and the list back, the world's line in its server's version; then, the world deleted and the browser said to
    keep worlds, the list with its two tabs rather than the creation, the browser's tab a list too (the pause menu asked
    again while the game closes it at once, as `check-lan.mjs` does). With `--net`, the page's link slowed (and 100
    ms): the bytes over HTTP before the new world was drawn (BYTES), then 30 s in the world watched (THIN: the game's
    server times a player out 15 s after an unanswered keep-alive, Paper 30 s, and sends its chunks in batches the client
    paces — the keep-alives and batches that came, the player still there); `--distance <n>` sets the render distance
    first (this headless browser is a weak GPU to the client: 2 by default), `--terrain` keeps the default world type (a
    superflat area weighs too little to load a slow link). `node tools/minecraft/worlds.mjs <manifest> --report [--state
    <s>]` lists each world's version against the server's (older: copied and upgraded at its next start, or refused for
    want of room; newer: not started) and exits, writing nothing — before a server version's change. Before a client
    release goes live, on its build, from scratch folders: `install-server.mjs --engines-dir <e>` with the dev release
    (`dev.sh serve`'s `engines/minecraft-web-client-dev`) and the sound pack linked in `<e>`, a games folder whose manifest has `"engine":
    "minecraft-web-client-dev"` and a `worlds` entry on free ports (`"control": 25590, "ports": [25591, 25592],
    "maxRunning": 1`), `systemd-run --scope -p MemoryMax=6G node tools/minecraft/worlds.mjs <manifest> --games-dir <g>
    --engines-dir <e> --state <s> --java <Java 25>`, `node src/server/server.js --port 8341 --games-dir <g>
    --engines-dir <e> --accounts <a> --open` and an account registered there; stopped afterwards (SIGTERM: the worlds
    saved). 2026-12-11, the r4 candidate: passed (created and joined in 18 s, played again after its server stopped in
    14 s, the player 1.8 high). 2026-12-11, the 26.3 server (a dev build of this change, a scratch manager on
    `minecraft-server-26.3`, a signed-in account given a world played on 26.1.2 — 7 diamonds, 13 copper ingots —; two
    browser runs, French, SwiftShader): the list "Mode Survie, Commandes, Version : 26.1.2", the version in italics;
    Load World copied it, the loading screen said "Mise à niveau des fichiers du monde" then the spawn's progress, the
    client joined as 26.3 in 17.6-18.5 s, the world drawn, the 7 diamonds and 13 copper ingots in the hotbar, no page
    error, no request outside the site. Those runs stopped at the pause menu (one `showModal` the game closed at once —
    `check-worlds.mjs` now asks again). After the review's fixes, the same scratch setup: `check-worlds.mjs --restart`
    passed (created and joined as 26.3 in 16.8 s, played again after its server stopped in 13.4 s, the block dug and the
    one placed kept; Optimize World's question — "Optimisation du monde", its warning, "Effacer les données mises en
    cache", the three buttons — then, "Je sais ce que je fais !", its progress straight to "Comptage des chunks..." with
    no copy's screen, done in 12.7 s, the list back with "Version : 26.3"; no request outside the site); then the
    account's 26.1.2 world on a manager whose server's upgrader fails (the stand-in above): "Sauvegarder et optimiser"
    showed "Création de la sauvegarde", then "Total de chunks : 1849", the bar and "369 / 1849", then "Échec ! :("
    kept, at 43 % and "801 / 1849", its Cancel back to the world list (the version still "26.1.2" in italics).
- **The world screens** as the game's (`src-patches/0073-sp-world-screens.patch`, 2026-12-11; read in the 26.1 client's
  CreateWorldScreen, WorldCreationUiState, SelectWorldScreen, WorldSelectionList, LevelSummary, EditWorldScreen and
  ConfirmScreen), for this browser's worlds and the private worlds alike.
  - **Create New World** is one screen (`src/react/CreateWorld.tsx`; its providers `CreateWorldProvider.tsx`, this
    browser's, and `CreateServerWorld.tsx`, a private world's): the tabs Game, World and More (Ctrl+Tab, Ctrl+1…3; Enter
    creates), Create New World and Cancel under them. Game: World Name, "Nouveau monde" (the folder it will get in its
    tooltip, the game's "Nouveau monde (1)" when taken — before: today's date), Game Mode Survival → Hardcore → Creative
    (Survival first — before: Creative), Difficulty (Normal; Hard and inactive in Hardcore — before: none, Peaceful),
    Allow Commands (on with Creative until the player sets it, off and inactive in Hardcore — before: always on), each
    with the game's tooltip. World: World Type Default, Superflat, Large Biomes, AMPLIFIED, Single Biome (plains: no
    customizer, its Customize inactive; Debug Mode with Alt held, this browser's), the seed read as the game reads it
    (`src/javaSeed.ts` and its test: trimmed, a long with its sign, else its String.hashCode — before: a preview line
    and no trim), Generate Structures and Bonus Chest as the game's switches. More: this browser's Data Packs (its one
    worldgen pack, `worldgen/datapack.ts`) and the version the world is played with; a private world has no More tab.
    Gone: Use Mods (its list of mods fetched from GitHub), the storage notes, the types Empty and Nether.
  - **Space Squid** makes them (the dependency patch of `@zardoy/flying-squid`): its noise generator takes Generate
    Structures off and Single Biome's biome as a recipe of the same noise settings (minecraft-worldgen's
    `structures: false`, a fixed biome source), Large Biomes and AMPLIFIED as its presets; level.dat gets what the game
    wrote before 1.16 and upgrades when it opens the world — GameType (the world's mode), LastPlayed, MapFeatures,
    `generatorName` `largeBiomes`, `amplified` or `buffet` with its biome, allowCommands as the world was made — and
    they are read back (a world opened again keeps its type, its mode for a new player, its commands; a world of the
    game since 1.16 by its WorldGenSettings, which it misread); a world saved before GameType was written gets none
    (its mode unknown: the list shows its player's — most of them were made in Creative —, never the client's default
    Survival saved over it); with Bonus Chest, the game's BonusChestFeature once, at a
    new world's spawn: a chest of `chests/spawn_bonus_chest` on top of a random column of the spawn chunk, a torch on
    each side that holds one.
  - **Select World** (`Singleplayer.tsx`, `SingleplayerProvider.tsx`, `src/worldScreens.ts`): each world as the game
    lists it — its name, "<folder> (<date>)" (the browser's short date and time; before: "3 days ago"), "<mode>,
    Commandes, Version : <v>" with Hardcore in red (before: the version, the folder and the size) —, the most recently
    played first, its icon (taken at its first play as the game takes it: the world's frame, its centre square at 64 ×
    64, `icon.png`), no group header; the game's buttons Play Selected World and Create New World, Edit, Delete,
    Re-Create and Back. Edit World (`EditWorld.tsx`): World Name (level.dat's LevelName rewritten, the rest kept), Reset
    Icon, Make Backup (the former Export: the zip named as the game names its backups, or a folder where the browser
    can), Save and Cancel; Delete asks the game's question ("'<name>' sera perdu pour toujours !", Delete / Cancel;
    before: the browser's confirm()); a failure stays on its screen in red (a private world's reason from the server,
    else the game's "Échec de l'accès au monde", "Échec de la sauvegarde", "Échec de la suppression du monde"), ready
    for another try, and either screen keeps its state under Make Backup's choice and progress; Re-Create opens the
    creation with the world's name, mode, difficulty, commands, type, seed and structures (its version when the screen
    offers it, else the default one). A private world the same: its seed as its server made it
    (`tools/minecraft/worlds.mjs` asks its console's `seed` once it runs and keeps it), Single Biome made by its server
    (`level-type=minecraft:single_biome_surface`).
  - Checked without a browser (Space Squid and a bot of the built tree joined in memory, as `squid-check.mjs` does: a
    creative world without commands written and read back — not an operator, its mode and difficulty kept —, a hardcore
    one with the hardcore flag at login and again after a reload, the bonus chest with its loot table and four torches,
    Single Biome desert generating desert only; `squid-check.mjs` keeps the first and the chest, and an older world
    saved again without a GameType), on a scratch 26.1.2 server (Single Biome: no forest within reach, plains at the
    spawn; its console's seed of "Glacier" 1772835215, the client's own hash of it; "+42" read as 42), and in a browser
    (2026-12-11, French, SwiftShader, a guest): the creation opened by itself, Hardcore → "Difficulté : Difficile" and
    the commands inactive, the world joined with hardcore hearts and Hard; the list "Nouveau monde (11/12/2026 15:42)",
    "Mode Hardcore, Version : 1.21.4" in red, its icon; a second world with the defaults (Survie, Normale, Commandes :
    Non), superflat, in "Nouveau monde (1)", not hardcore, Normal; Re-Create with Hardcore and the seed 12345; a rename;
    the deletion's question; no request to another site, no page error. After the review (same day, a second browser
    run): a Creative world made into one of before GameType (level.dat without it), listed "Mode Créatif", played and
    saved again, still without GameType and still Creative; Edit World hidden under Make Backup's choice, back with the
    name typed once Escape closed it; a name typed with spaces around it saved trimmed ("Renommé"); a deletion refused
    by the folder shows "Échec de la suppression du monde" in red, and Delete again deletes it. Not done: the game's
    preset editors (Superflat's layers, Single Biome's biome), Game Rules and Experiments in More, Open World Folder /
    Optimize World (a browser has neither), Re-Create keeping a bonus chest of this browser's worlds (not in a level.dat
    of before 1.16), a private world's icon.
- **Open to LAN** (`src-patches/0061-open-to-lan.patch`: the client's `localServerMultiplayer.ts`,
  `react/OpenToLanScreen.tsx`, `react/lanWorlds.ts`; `src/server/ports/minecraft-lan.js`; the manager's `lan` and
  `admit`, 2026-12-11): the game's pause-menu button, beside Options… as in the game, for a world the player plays — a
  private world, or one of the browser's own single player —, through Orthros instead of a local network. Its screen is
  the game's (its title, "Settings for Other Players", Game Mode — Survival, Spectator, Creative, Adventure, from the
  world's own — and Allow Commands — the world's own —, Start LAN World and Cancel; no port field), in the game's texts
  of the player's language; the chat then says the game's line with a code where the game gives a port ("Partie locale
  hébergée avec le code [K7Q2MX]", green, copied on a click, as the game's port), and `/publish [allowCommands]
  [gamemode] [port]` does the same (the port taken and left). The version's "local network" is this site's players who
  may play it (D170 libraries, signed in where the version wants it): their Multiplayer lists the open worlds, refreshed
  every 3 s, as the game's LAN worlds ("Monde en réseau local", the host's "<player> - <world>"; `GET
  /api/minecraft/<manifest>/lan`; joined, one is not saved to the player's servers or their history, as the game saves
  no LAN world: its code lasts one session), and Direct Connection takes the code alone. A guest joins through the
  gateway with a name of their own, at `lan-<code>.<manifest>:443` or the code alone — `lan.dial` makes the connection
  once the login's name is checked:
  - a private world (`POST /api/minecraft/<manifest>/lan { world, gameMode, commands }`, its owner's): the manager makes
    the chosen mode the server's default (a new guest starts in it) and gives it to each guest at each join — as the
    game forces its LAN mode, a hardcore world aside —, with commands makes every player an operator, the owner too (by
    a selector, no name looked up; of level 2, `op-permission-level`: a guest's `/ban` is an unknown command — the owner
    of a world with commands keeps the level 4 of its `ops.json`), lets a guest in by writing their name on the world's
    whitelist (`whitelist reload`), and no longer freezes the world in the owner's Game Menu. Nothing stays: the
    whitelist and operators are written again at the next start, the ban lists emptied (no ban by a guest or its owner
    outlives the session), the world's own default mode put back before it stops. Its guests leave with their host: Save
    and Quit stops the world at once ("Serveur fermé"), and a world whose owner has been away a minute is stopped.
    Checked on the game's server 26.1.2 (scratch, 2026-12-11): `defaultgamemode creative` then a new guest logs in
    creative, `op @a[name=…,limit=1]` "Made … a server operator" (offline UUIDs in ops.json), `whitelist reload` lets
    the written guest in and a third player is refused (`multiplayer.disconnect.not_whitelisted`), `list` read as the
    manager reads it, `gamemode adventure <guest>`; with `op-permission-level=2` and empty ban lists, the guest made an
    operator gets level 2 (`/gamemode creative` works, `/ban <owner>` is `command.unknown.command`) while the owner's
    ops.json entry keeps 4;
  - a world of the browser (Space Squid): the page holds a WebSocket to `/api/minecraft/<manifest>/lan/host?version=&
    world=&gameMode=&commands=` (same origin, a player who may play the version with a name of theirs: the world is
    listed under it); each guest's connection is a channel of it — binary messages `[channel id, u32 big-endian][the
    game's bytes]`, text `{ type: 'hello', code }`, `{ type: 'open', id, name }`, `{ type: 'close', id }` — handed to
    the local server as a connection of its own (as the client's own sharing did); guests get the chosen mode at each
    join — from their login on, as the game forces it (r6: before, from their spawn) — and are operators only with
    commands (Space Squid makes everybody one), and keep their name's case (Space Squid
    lowercased a guest's: its `customGetUsername`, a second login of the same name still refused). Limits: one open
    world a host (another closes the first), 64 on the server, 8 connections a world, 4 MB/s a world (bursts of 4 s; the
    host's channel waits beyond), a guest that takes in less than its host sends dropped past 8 MB, a host that stops
    answering pings for 90 s closed; the world closes with the page's channel.
  Checked: `tests/minecraft-lan.test.js` (the version's players only, a name of their own, both kinds of world, one
  world a host); in a browser (2026-12-11, dev server, SwiftShader, the script `tools/minecraft/check-lan.mjs` is made
  from: `tools/with-browser-slot.sh node tools/minecraft/check-lan.mjs <manifest> --url <server>`): a guest of the site
  creates a flat world, Game Menu > Open to LAN (the screen as above, Creative), Start LAN World: "Local game hosted
  with the code [T9QDH3]" 9 s later; a second player, in French, sees "Monde en réseau local" / "<host> - world" in
  Multiplayer and joins: in the world 14 s after the code was given (its page's load included), in creative, each in the
  other's player list; no request outside the site. (That run showed the guest's name lowercased: fixed since.) Again on
  the final build, twice (load ~30): the guest's name kept its case ("LanGuest7h6c" in both lists), the code 5-7 s after
  the host was in its world (its screen included), the guest in the world 12-15 s after the code (its page's load
  included); the world not in the guest's servers list nor its history — only in the client's `lastConnectOptions`, its
  development reconnect aid, which every join writes. The second run's guest had no player list yet 3 s after spawning:
  the check now waits up to 20 s for both lists. On the r6 candidate (2026-12-11, the check made for 0073's Create New
  World: a superflat survival world, Open to LAN with Creative for the others): the guest in creative the moment its
  world showed, the host in survival, the code 8.6 s after the host was in its world, the guest in the world 10.9 s
  after the code (its page's load included). The check also reads each player's view in Space Squid and the guest's
  chunks (VIEW: more than the first square of the world's `view-distance`; since connection-and-settings-packets, a
  client sending its client information only in the configuration phase as the game does, a guest whose view Space
  Squid did not keep got no chunk past that square — "The connection's own packets"). The client's own sharing is gone: its "Copy Join Link", QR and share
  buttons, `/share` and `/close`, the `?connectPeer=` join links and their peer-to-peer join (Trystero over its authors'
  relay `wss://p2p.mcraft.fun`, with Google's and Cloudflare's STUN servers) — nothing of it is in the bundle. Not done:
  a list of chosen players (any player of the version may join, as anyone on a local network), the game's "Scanning for
  games on your local network" line under the list, a private world's guests' own Orthros checks beyond the gateway's
  (the manager trusts the name the gateway admitted).
- **The page** (`/ports/minecraft/<manifest>/`) has the frame every game has; its loading screen shows the servers'
  state (`/api/minecraft/<manifest>/status`: each server's name, online, version, players, description, icon) and, for a
  server with `public`, the address a player types in the game itself (Java Edition), the player's name and the client's
  version for the servers (`clientVersions`, the first by default; remembered by the browser). Play takes the name, then
  opens the client's own page in a frame (`app/<release>/index.html?username=<name>&mcVersion=<version>&b=<build>`: its
  files under the release's id, cached for good — a new release, new addresses; `app/…` without it, revalidated) on its
  main menu: Singleplayer (private worlds, or worlds in IndexedDB of this origin: create, load, export) and "Connect to
  server" (shown as the game's Multiplayer), whose list shows the version's servers with their state ready to join
  ("The multiplayer screen"). The header follows its
  mouse capture and animation frames; the client's own full screen is the page's ("The game's keys").
- **The client as served** (`/ports/minecraft/<manifest>/app/…`): its files from the release; `config.json` made from
  the manifest (`clientConfig`: the version's servers as its recommended ones — address `<server id>.<manifest>:443` —;
  none of its authors' public proxies, servers, relays or map provider; players' skins not looked up on playerdb.co and
  no proxy for the game's texture server, `skinTexturesProxy` empty ("Players' skins"); no packet recording buttons on
  the pause screen, no frame rate counter of its own — `renderDebug`, the Orthros header has one —, no notes panel
  beside the inventory — `inventoryNotes` —, no performance numbers for its authors' proxies — `sendPerfData` —, every
  mouse move counted — `preciseMouseInput` —, no custom channels — `customChannels`, the client's own plugin messages,
  with which a server shows images, videos and pages of any site in the world; already off for every address but
  ws://, off whatever the address since wave 4 `outside-requests-hardening` —: settings it takes from a remote config only when forced, which locks them
  (`forceSettings`; appConfig.ts `loadAppConfig` applies `defaultSettings` only to forced keys, "todo apply
  defaultSettings … in case of remote config"), so Orthros' other new defaults are made in the sources; its release's
  languages, `supportedLanguages` of the release's own `config.json`, for Options > Language; the title screen's version
  line, `rightSideText` "Minecraft <the first client version>", and no splash of Orthros' — "The title screen and the
  menus' backgrounds" —; no client mods, `showModsButton`; `lockedServers` — "The multiplayer screen" —; the resource
  packs the manifest declares for its servers, at this site's address, `serverResourcePacks` — "Resource packs" —;
  `allowAutoConnect` off); `index.html` without its scripts from other sites (its authors' audience statistics) and with
  Orthros' patch first (`src/ports/minecraft/client-patch.js`, from the page's build); no `service-worker.js` (the
  client never keeps its own copy of the page's code) nor `gendata-ext.zip` ("Single player"). The patch changes what
  the client fetches, not its code: `config.json` gets this site as its proxy, the player's version for the servers and
  the title screen's version line, and the page's language as its default ("Languages"); the state of a listed server,
  which the client asks of api.mcstatus.io, is answered from Orthros' status (a world opened to LAN: from its list,
  "Open to LAN"; another server: offline), with the server's message of the day as its text component, its players'
  names and the measured round trip ("The multiplayer screen"); `lockedServers: true` in the config (no Add Server, the
  player's own list unlisted); CSS hides what leads outside (the main menu's links to its authors' sites, a server's
  join link to their site, and the pause screen's join-link row — their relay: gone from the client since Open to LAN,
  the rule kept for an older release the server may still serve, a manifest not yet switched or a rollback), the pause
  screen's buttons on its left (the owner's wish) and, for the releases before `0033-item-tooltips-names.patch`, the
  item id line under a tooltip. The owner's layout: Singleplayer above Multiplayer (its "Connect to server", renamed) on
  the main menu, the game mode and the version on the world creation screen itself (its "More options…" opened at once;
  its fixed "Save Type" gone) — a MutationObserver relabels and opens them as the client draws those screens. And a
  computer's touch screen is not shown to the client when the computer has a mouse or a touchpad (`any-pointer: fine`):
  the client's inventory library (minecraft-inventory `useMobile`) takes any touch capability —
  `navigator.maxTouchPoints > 0`, `ontouchstart`, a coarse primary pointer — for a phone and then ignores mouse clicks
  on its slots: on the owner's laptop nothing could be clicked in the inventory (2026-12-10; reproduced with a
  touch-capable browser context, fixed with the same context plus a fine pointer). A phone or a tablet keeps its touch.
  Its interface's scale is at most the largest that fits the window (320 × 240 units, the game's own automatic rule:
  `window.currentScaling` capped): the client kept 3 on any window over 980 px wide, and the inventory's recipe view
  went out of a laptop's window (the releases with the game's GUI Scale — "The Options screens" — do it themselves: the
  cap then changes nothing). Orthros' parameters of its address (`username`, `mcVersion`, `b`) survive the client's own
  reloads of its page — single player's Save and Quit to Title and its death screen's Title Screen strip the query then
  reload, its Reset App and an update replace it (leaving a server or a private world returns to the menus without a
  reload: "Joining and leaving") —: kept in the tab's sessionStorage, put back in the address before the client reads
  it, and re-added to any address of its own page the client gives `history.replaceState`/`pushState` (its own
  parameters left as they are). Without them the reloaded client had no name (a browser prompt at Join, and the gateway
  refuses another spelling) and its servers lost the chosen version. The name never goes to the client's localStorage
  `username`: its name field would be editable. The `:443` in a server's address: a port other than the game's usual
  one, for which the client looks up the name's service record — since `src-patches/0061-open-to-lan.patch` its
  `src/shims/dns.js` answers "none" at once instead of asking Google's DNS (then mcstatus.io): an address typed without
  a port, a LAN world's code, is joined as typed.
- **The gateway** (`minecraftGateway`, the client's own proxy protocol): `POST /api/vm/net/connect { host: <server
  id>.<manifest> }` gives a token — a host that names no server of a Minecraft version (nor its owner's running private
  world, nor a world open to LAN for a player of its version: "Open to LAN") is refused: this server is nobody's
  proxy; its reason is in the page's language (Accept-Language), and the client shows it alone as the connection's
  failure —, then the WebSocket `/api/vm/net/socket?token=` becomes a TCP
  connection to that server on `127.0.0.1:<port>`, from a loopback address of its own (`127.65.0.0/16`: the server
  throttles connections per address). Same-origin pages only, 64 connections at once, a token used within 30 s. The
  client's direct WebSocket transport (`ip=wss://…`) is not used: v3.3.0 starts the login twice on that path
  (`emit('connect')` beside the library's own), which a real server kicks ("Unexpected hello packet").
- **Names** (`nameRegistry`, `<accounts dir>/minecraft-names.json`): the servers run in offline mode, where a name is
  anyone's to type, so Orthros keeps who chose which. A player — their Orthros account, else this browser (a guest key,
  cookie `orthros_mc`, HttpOnly, path `/api`, a year) — has one name, the last they chose: theirs while they keep it,
  nobody else may take it (whatever the case); choosing another frees it (the owner's rule, 2026-12-10). The page fills
  in the account's name on any device. `reserved` names (the servers' operators) only the Orthros account of the same
  name may take. The gateway reads the client's handshake and login start before anything reaches a server: a status
  request passes, a login only with a name this player holds (exact spelling), else the client gets the game's own login
  refusal ("This name is not yours…", in the page's language) and the server sees nothing. A transfer's connection (the
  game's TRANSFER intention, 3: a server's `transfer` packet sent the client to another server) is a login all the same,
  under the same check; the client follows a transfer only to a server of its version (its address or its `public`
  name and port, from `status`) or one of the player's private worlds, any other host refused with the game's
  "Connection failed while transferring to the server", and the target accepts it only with `accepts-transfers=true`
  (FC2M2: false). A guest's name moves to their
  account when they take it again signed in. `guests: false` keeps a version for accounts. Players who join a server
  directly with a regular game client (its port opened to the internet) are not covered: the owner chose to keep it open
  as before (D169). Its public name is `<server>.minecraft.chalco.website`, an A record "DNS only" (Cloudflare relays
  the web, not the game's protocol) to the machine, port 25565 open in fleet.toml and in chalco's iptables `INPUT` chain
  (`/etc/iptables/rules.v4`). More servers on other ports: the address with its port, or later a proxy on 25565 that
  routes by the name typed (Velocity's forced hosts).
- **The servers** are not Orthros': FC2M2 is `/srv/minecraft_servers/server_pc` (Paper 26.3, unit
  `minecraft-pc.service`, ViaVersion + ViaBackwards so that every offered client version joins, console by RCON
  `./rcon.py`). A newer server than the client's version (26.3 against 26.1, before `0065-native-26-3.patch`, or an
  older version a player chose) shows the blocks, items and mobs added since with ViaBackwards' stand-ins, their nearest
  older look. Keep FC2M2 on 26.3 until the client speaks 26.4 ("26.2 and 26.3 natively": the same steps for 26.4), or a
  third ViaBackwards step comes back.
- **Mojang's files** the port uses are not in Git (NOTICE.md): each is downloaded from Mojang's own servers
  (piston-meta, piston-data, resources.download.minecraft.net) by a build or an install, checked by the digests of
  `lock.json`, and kept on this machine — the game's sounds (the sound pack in `data/engines/`, served to the version's
  players), its language files (a release's `app/lang/`), the bitmap fonts of text components, the win screen's texts,
  the title screen's splash texts and edition logo, its pack icon, and its panorama as WebP (`app/vanilla-assets/`),
  the entity models read from its client jar at each build (in the release's bundles), and the dedicated server of
  private worlds (`data/engines/minecraft-server-26.3/`, before it `minecraft-server-26.1.2/`, run here, never served). The patches carry tables of the
  game's values read in its classes and data (biome colours, map colours, default rarities and enchantment tags, the
  lightmap's, the blocks' sound types, the items' default components, potions, effects and attribute sentiments, the
  particles' numbers, the models' poses, the dyes' sign and pattern colours, the default font's advances, the creative
  inventory's tabs — read by the 26.3 server's own classes, its jar kept in the builds' cache, never served: NOTICE.md
  lists them), no file of the game; the textures, default skins and fonts the client already had are its own
  dependencies' (mc-assets, its `mojangles.ttf`). The client's minecraft-data with 26.2 and 26.3 is not Mojang's:
  minecraft-data's own (MIT) with the data of its open pull requests, kept in `data/engines/src/`. Whether the site may
  serve the sounds (422 MB for 26.1's pack, more with 26.3's), the language files and the credits to its players is the
  owner's decision (DECISIONS.md), as for the textures the client bundles — and, since r6, the title screen's panorama,
  splashes and edition logo and the pack icon.
- **Check**: `tools/with-browser-slot.sh node tools/minecraft/check.mjs <manifest> --url <server> [--players 2]
  [--version v] [--net KB/s] [--hidden minutes]` — a reserved name refused on the page, then each guest (a context each)
  goes from the client's main menu to its multiplayer list, selects the first server and joins it; outside requests
  listed; per guest the time its world showed (SHOWN) and the bytes its page took over HTTP until then (BYTES).
  `--hidden <minutes>` (one guest, under `xvfb-run`): its tab then hidden behind another tab for that long, as a player
  who switched tabs — Chrome started directly in a window (none of Playwright's switches that turn background throttling
  off) and driven over CDP without Playwright's focus emulation (`connectOverCDP` `noDefaults`: a page it emulates stays
  "visible") —; the guest must stay on the server's list (read every 15 s), connected, its page really hidden (HIDDEN:
  its visibility changes, the longest gap of a 1-second timer, the keep-alives answered, its audio contexts).
  2026-12-10, SwiftShader: two players joined in 10.7 s and saw each other (26.1); 1.21.4 and 1.12.2 joined; at 300 KB/s
  and 100 ms a first visit joined in 30.5 s; no outside request. Single player: a world created, drawn, saved and listed
  again. The inventory with real input (xdotool, headed Chrome): items picked up and put down, in survival and creative;
  with a touch screen, nothing before the patch, picked up after it. Single player's Space Squid without a browser:
  `node tools/minecraft/squid-check.mjs <client tree>` ("Single player survival"); private worlds: `check-worlds.mjs`,
  Open to LAN: `check-lan.mjs`, riding: `vehicles-check.cjs` (above). `check.mjs` also reads the title, Options (the
  game's since `0074-options-screens.patch`, else the client's settings) and pause screens in French when the release
  has the interface's language (FRENCH in its RESULT line).
- **Checked in a browser on r6** (2026-12-11, browser-verification-sweep: what earlier packages built but could not
  see, on the stacked build — the pinned sources with `src-patches` 0001-0079, its dist the live release's — served by
  a dev server; SwiftShader, the browsers through the slot guard; evidence, logs and the sweep's own script in
  `data/proof/minecraft-2026-12-11/browser-verification-sweep/`).
  - *A scratch vanilla 26.3 server* (hardcore, superflat, commands by RCON; the client on 26.3 in French; one headed
    Chrome under Xvfb, real keys by xdotool; four runs, the last two re-checking what the first ones' script got
    wrong):
    - 26.2/26.3 content: the creative inventory's search finds 26.3's items by their French names — Cinabre and its
      variants, Soufre and its variants, the Œuf d'apparition de cube de soufre, the 16 Coussins, the Peuplier set —; a
      summoned sulfur cube drawn; 26.3-only sounds played from the 26.3 pack (`block.sulfur.place` and
      `block.cinnabar.place` by `/playsound`, the small sulfur cube's jump and squish).
    - The recipe book (survival, every recipe given): four tabs bounced as the book opened on the new recipes; the
      search "chêne" kept 5 collections, "minecraft:oak" 5, "autre:oak" none, "minecraft:" a full page.
    - Use poses (first person, and third for the spear and the trident): the trident raised in the rain, then
      Riptide's launch (+10 blocks, its `riptide3` sound, the trident pointing ahead while spinning); the brush on the
      ground, a bundle holding items, a goat horn at the mouth, an iron spear raised (a plain one, given without
      components), the trident and the spear held up in third person. Riptide's third-person spin was not
      caught: over before a frame of SwiftShader's 6 fps showed it.
    - The glint, counted in the renderer's scene (its glint overlays per entity) beside a plain twin of each: a framed
      sword 1 overlay against 0, a dropped sword 1 against 0, a dropped enchanted golden apple 1 (its default glint),
      an armour stand's four enchanted pieces 4 against 0, the held sword 1; on screen the framed enchanted sword's
      purple sheen (+4 blue, +2 red on average over the frame against its twin).
    - The framed map's turn: an empty map used at the spawn over an F of red wool, framed at ItemRotation 0, 1, 2 and
      3: the F upright, then turned 90°, 180° and 270° clockwise as seen, the player's marker turning with it, as the
      game's ItemFrameRenderer turns a map by quarter turns.
    - The elytra: jump twice in the air wearing one (survival), the glide confirmed by the server and its loop
      (`elytra_loop`) heard. The Nether's ambient particles (`spreadplayers` into each biome, the renderer's particle
      module counted 4 s): basalt deltas 2468 white ash, soul sand valley 218 ash, a warped forest's edge 56 warped
      spores (the crimson forest's spot had no room to spread to: not counted). With Night Vision on, the warped
      forest's fog is bright pink and the soul sand valley's cyan, as the game brightens a fog's colour.
    - Hardcore death (`/kill`): "Game over !", the death message, "Score : 0", "Devenir spectateur" and "Menu
      principal", no Ressusciter; Devenir spectateur puts the player in spectator mode (the ordinary death screen —
      "Vous êtes mort(e) !", Ressusciter — seen on FC2M2, below).
    - Escape and the keyboard lock with real keys: out of full screen, the mouse captured, Ctrl held once shows the
      page's Ctrl+W hint (in French); Escape frees the mouse (the browser's) and the pause screen opens and stays
      (escape.js `freedOpensMenu`); Escape again: back in the game, the mouse captured again. F11: the Orthros page's
      full screen with its keyboard lock; Escape opens the pause screen and keeps the full screen, Escape closes it;
      Ctrl then W held: the game's sprint forward (3.2 blocks to a wall; 10.7 in an earlier run), no leave prompt, the
      tab kept; Escape held 2.6 s leaves the full screen (Chrome's own way out). In one run Ctrl and W were pressed at
      the same instant (xdotool, 0 ms apart): the game saw the sprint, not the forward key; 250 ms apart, as a hand
      presses them, it walks.
    - Not right: the player's own goat horn and brush make no sound for them — the game plays both on the user's side
      (`InstrumentItem.play`, `BrushItem.onUseTick`, whose dust particles are the client's too), the server leaves the
      user out —; the spyglass's use and stop do sound.
    - Not checked: capes (offline-mode servers carry none), the sniffer's digging loop (its AI digs when it likes),
      the Key Binds screen's gamepad column, the recipe book's reset at a new login.
  - *FC2M2* (Paper 26.3) as Check guests, no command: `check.mjs --players 1 --net 85` from a cold cache joined and
    spawned at 64.3 s, the world shown at 73.6 s, 4449 KB over HTTP before it (r6's own measurement above: 59.3 s,
    72.4 s, 4.3 MB), French ok, no outside request. `check.mjs --hidden 10`: the tab hidden behind another for 10
    minutes, the guest on the server's list at every poll and after, never disconnected, 588 keep-alives answered
    meanwhile; the page's 1-second timer kept its pace (median 1000 ms, longest 1002: no intensive throttling, as for
    an audible tab — the client's silent keep-awake sound, its audio contexts running). The guest was killed by a
    spider meanwhile, as an idle player is.
  - *Open to LAN* (`check-lan.mjs`, dev server): the host in its flat world at 9.9 s, the code in chat, the guest in
    French finding "Monde en réseau local" and in the host's world at 29.4 s, creative from its login, each in the
    other's list, the world saved nowhere, no outside request.
  - *A private world* (scratch manager, vanilla 26.1.2, the client on 26.1; `check-worlds.mjs --net 85`, cold cache):
    the creation opened by itself at 41 s (the page's files over the slow link), the player in the new world 44-49 s
    after Create (its server started meanwhile), 4.7 MB over HTTP before it was drawn; three runs passed the whole
    check (create, dig, place, save and quit, play again, the list's tabs). The render distance matters there: this
    headless browser is a weak GPU to the client, whose default is then 2 — 25 columns, 58 KB over the game's
    WebSocket before the world showed (`check.mjs`'s numbers above are at that distance too). At a computer's 10
    (`--distance 10`, the server's 8), a superflat area came whole before the spawn (213 KB) and left the link nothing
    to carry; on real terrain (`--terrain`) the 30 s after the spawn carried 724 KB in 67 chunk batches of 1.4 columns
    on average (94 columns; the game's WebSocket got ~24 KB/s of the 85 under CDP throttling), 3 keep-alives answered
    within the 15 s, no time-out: the game's batches paced by the client's answers, as in the game. That terrain run
    then stopped on the check's own `/give`, whose answer came behind the chunks after the 2 s it waited (it now waits
    up to 15 s), not on the client. One 404 in the page's console in each run, not identified (the dev server logs no
    requests).
