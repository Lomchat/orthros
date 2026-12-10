# Orthros

**Windows games in the browser, unmodified, on the player's own machine.**

Orthros runs the original Win32 executable of a PC game in Chrome: an x86-32 emulator (a reference interpreter and a
dynamic recompiler from x86 to WebAssembly), a PE32 loader, and a reimplementation of the public Win32 and DirectX
APIs on top of the browser's (WebGL2, WebAudio, DOM input), with the game's files streamed over HTTP and cached in the
browser. The game runs on the player's CPU, memory and GPU; the server only serves files, accounts and multiplayer.

Beside the emulator, Orthros hosts **browser ports**: games whose engine exists as open source run on that engine
compiled to WebAssembly (OpenMW for Morrowind, Xash3D FWGS for Half-Life and Counter-Strike 1.6, reVC for Vice City, a
Minecraft web client), with the original game files, in the same library, with the same accounts and saves.

Everything in the emulator is written from scratch, in plain JavaScript modules with no build step and no third-party
runtime dependency.

> Orthros contains no game. You need your own copy of each game you install on your server. See [NOTICE.md](NOTICE.md).

## What runs today

| Game | How |
|---|---|
| The Battle for Middle-earth (1.08 Complete Edition, 2.22) | Windows executable in the emulator |
| The Battle for Middle-earth II (1.06, 1.09), The Rise of the Witch-king (2.01, 2.02) | Windows executable in the emulator |
| Age of the Ring (a BFME II mod) | Windows executable in the emulator |
| Grand Theft Auto: Vice City 1.1 | Windows executable in the emulator; also on reVC (`re3` port) |
| The Elder Scrolls III: Morrowind | OpenMW (`openmw` port) |
| Half-Life, Counter-Strike 1.6, Half Strike (Half-Life Arsenal) | Xash3D FWGS (`goldsrc` port), with dedicated servers for multiplayer |
| Minecraft: Java Edition | a web client of its protocol (`minecraft` port), joining a server |

Win32 features: Direct3D 8/9 and D3DX9 (rendered by WebGL2 in a worker), DirectDraw, DirectSound and winmm (mixed in an
AudioWorklet), DirectInput and window messages, DirectShow and MCI video, Winsock over a virtual LAN (multiplayer
between browsers), the registry, saves kept in the browser and on an account.

The long-term goal: `orthros run <folder>` runs any 32-bit Windows game folder.

## Requirements

- **Chrome** (or Chromium) on the player's side. Orthros relies on WebAssembly SIMD and threads, SharedArrayBuffer,
  JSPI, OPFS and WebGL2; other browsers are not supported.
- **Node.js 24** or later for the server.
- For development: Python 3, and clang / lld 18 to build the native x86 reference oracle and the Win32 test programs.
  `npm ci` installs Playwright, used only by the test harness.

## Quick start

Run one game folder (an installed Windows game):

```sh
git clone https://github.com/Lomchat/orthros.git && cd orthros
node bin/orthros.mjs run "/path/to/Game Folder" --open     # serves the folder, opens Chrome on it
node bin/orthros.mjs scan "/path/to/Game Folder"           # what Orthros makes of its executables (docs/compat-scan.md)
```

`orthros run` needs no file of its own for the game: it picks the main executable by generic rules (installers,
uninstallers, launchers and tools set aside; the name closest to the folder's, then the largest). A `manifest.json` in
the folder, or `--exe` / `--args`, choose otherwise.

Serve a library of games:

```sh
make serve            # http://localhost:8080, every game of data/games/
node src/server/server.js --port 8080 --accounts /var/lib/orthros/accounts --admins <name>
```

Without `--accounts`, every installed game is offered to everyone and saves stay in the browser. With `--accounts
<dir>` (a SQLite database, persistent, never inside the served tree), players have accounts, their saves are kept on
the server, and each player sees the games of their own library, given by access codes and invitation links from the
`/admin` page (`--admins`); `--open` offers every game to everyone again. Operating a server (backups, sign-in with
Google, frozen builds, diagnostics): [docs/operations.md](docs/operations.md).

## Installing a game

Each directory of `data/games/` is one game, found by the server at runtime: no source change to add one.

```
data/games/<game>/
  manifest.json            what the game is: versions, executables, languages, dependencies
  base/                    the files common to every version
  versions/<version>/      one folder per release: its files override base/'s, case-insensitively
```

```json
{
  "schemaVersion": 1,
  "id": "my-game",
  "name": "My Game",
  "defaultVersion": "my-game-1.0",
  "defaults": { "mount": "C:\\Game" },
  "versions": [
    { "id": "my-game-1.0", "dir": "1.0", "version": "1.0", "exe": "game.exe", "languages": ["en", "fr"] }
  ]
}
```

Version ids are stable: browser caches and saves are tied to them. A game that needs another declares it
(`"requires": [{ "game": "other", "version": "other-1.0", "mount": "C:\\Other" }]`); a game that checks for its disc
declares `"cdrom": "D"`. A browser port declares its `runtime` (`goldsrc`, `openmw`, `re3`, `minecraft`) and that
runtime's object instead of `exe`. The full contract: [docs/game-manifest.schema.json](docs/game-manifest.schema.json).
The game files are never modified: what a game needs is a generic fix in Orthros, or a field of its manifest.

## Playing

- The game's files are read on demand, as compressed ranges, and kept in the browser's private storage (OPFS): the
  next launches do not download them again. "Download first" on a game's card fetches the whole game before playing;
  the settings' "Offline copy" fetches it in the background. On a slow link, the game's own reads go first
  ([docs/slow-network.md](docs/slow-network.md)).
- The mouse is the same for every game: a click in the game captures it (pointer lock), Escape releases it. Captured,
  DirectInput receives raw relative motion and the game's cursor stops at the screen's and `ClipCursor`'s edges; the
  page shows the game's own cursor only when Windows would.
- Saves stay in the browser, can be exported and restored as `.orthros-save` archives, and are synchronised with the
  player's account when signed in (20 versions kept per game).

## How it works

| Directory | Role | Runs in |
|---|---|---|
| `src/cpu` | x86-32: decoder, reference interpreter, flags, the x86→WebAssembly JIT (`jit/`) | browser worker and Node |
| `src/loader` | PE32 loader: sections, imports, relocations, TLS, SEH, resources | browser worker and Node |
| `src/win32` | the Win32 API, one module per DLL | browser worker and Node |
| `src/gfx` | DirectDraw / Direct3D / GDI → WebGL2, shader translation, the render worker | browser |
| `src/media` | audio and video decoding (MP3, MPEG-1, AVI, WAV) for DirectShow, MCI and the games' codecs | browser worker and Node |
| `src/vfs` | the virtual file system: C:\\, the registry, the game over HTTP ranges, the OPFS cache | browser worker and Node |
| `src/core` | the machine: threads, scheduling, snapshots | browser worker and Node |
| `src/web` | the player's page: home, the frame around a game (`shell.js`), the emulator's worker, downloads, accounts | browser |
| `src/ports` | the browser ports' pages (`goldsrc`, `openmw`, `re3`, `minecraft`), never imported by the Win32 runtime | browser |
| `src/server` | the Node server: catalog, game files, accounts, saves, multiplayer, snapshots, learned prefetch | Node |
| `src/server/ports` | the ports' server side | Node |
| `src/shared` | protocols and formats read on both sides | both |
| `tests` | `node --test` unit tests | Node |
| `tools` | the test harness (`headless.mjs`), measurements, checks, generators, the native oracle, the ports' build scripts | — |

A few design points:

- Guest memory is one 2 GB `WebAssembly.Memory`; a guest address is its offset.
- JIT-compiled code never calls into JavaScript: at an API boundary it writes the registers back to the thread state
  and returns to the dispatcher. Guest threads are green threads on one worker.
- A running machine can be snapshotted and resumed ([docs/snapshot.md](docs/snapshot.md)).
- Every optimisation is measured, before and after, with the harness (`tools/headless.mjs`) or with players' telemetry.

More in [docs/](docs/): for example [api-layer.md](docs/api-layer.md), [jit-code-shape.md](docs/jit-code-shape.md),
[render-worker.md](docs/render-worker.md), [thread-scheduling.md](docs/thread-scheduling.md),
[browser-ports.md](docs/browser-ports.md), [openmw.md](docs/openmw.md), [mmo.md](docs/mmo.md). The docs cite decisions
by number (D069, D099…): they refer to the maintainers' decision log, which is not part of this repository.

## Development

```sh
npm ci                # Playwright, for the harness and the browser tests
make test             # unit tests, and CPU conformance against the native oracle when it is built
make tools            # the native x86-32 reference oracle (clang -m32)
make test-full        # every randomized sweep at full depth
node tools/headless.mjs <manifest-id | folder> --seconds 60   # boots a game in headless Chromium, measures frames
```

Tests that need installed games skip without them; the CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs
the rest on every push.

## Contributing

Issues and pull requests are welcome. The project's rules:

- **No game-specific code in the Win32 runtime.** A game that fails shows a fidelity bug in Orthros: fix it generically,
  so every game benefits. The only per-game file is the game's `manifest.json`.
- **Written from scratch.** Do not copy code from other emulators or compatibility layers (Wine, v86, Box86, DXVK…).
  The browser ports are the exception: they run pinned third-party engines, confined to `src/ports/`,
  `src/server/ports/` and `tools/<port>/`.
- **Game files are never modified, and never committed.**
- Plain JavaScript ES modules with JSDoc types, no build step; code and comments in English.
- Tests for what matters: a test should catch a real bug. `make test` stays under a minute or so.

By contributing, you agree that your contribution is licensed under the same terms as the files it changes (see
below).

## Licence

Orthros is free software under the **GNU Affero General Public License, version 3 or later** ([LICENSE](LICENSE)): you
may use, study, modify and share it; if you run a modified version as a service, you must offer its source to its users.

The patches to third-party engines in `tools/<port>/patches/` keep the terms of the projects they modify (GPL-3.0 for
OpenMW, GPL-2.0-or-later for cs16-client, the Half-Life 1 SDK License for the parts ported from it, the authors' terms
for Vice Extended): details and credits in [NOTICE.md](NOTICE.md), licence texts in [LICENSES/](LICENSES/).
