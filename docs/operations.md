# Operating an Orthros server

How the reference deployment is laid out and run, and the tools to diagnose a game. Paths are the reference
deployment's (`/srv/orthros`, `/var/lib/orthros`): adapt them to yours.

## Folders outside Git

Three folders of the checkout stay outside Git, each with its rule:

| Folder | Content | Rule |
|---|---|---|
| `data/` | everything precious that exists only there | never deleted; snapshotted every night by restic |
| `data/games/` | the installed games: `<game>/manifest.json`, `base/`, `versions/<version>/` | game files never modified |
| `data/engines/` | the browser ports' engine releases (`<release>/`) and their pinned sources (`src/`) | |
| `data/installers/` | installers, mod archives, import receipts, the operator's source files | |
| `data/wine/` | a diagnostic Wine prefix (the installer's tools and manifests, no copy of the games) | |
| `data/corpus/` | an instruction corpus recorded from a game (an input of `make test`) | |
| `data/proof/` | captures and evidence cited by the docs | |
| `backups/` | `restic/`: the backup repository; `manual/`: one-off copies made by hand | see [backups.md](backups.md) |
| `build/` | regenerable outputs: the oracle, the PE test programs, the Node CLI's profiles (`build/saves/`) | disposable: `make clean` erases it |

The services' state is in `/var/lib`: `orthros` (accounts, learned data, telemetry, caches), `orthros-goldsrc`,
`orthros-openmw` (OpenMW worlds and accounts), `orthros-minecraft` (the Minecraft private worlds). Tests write under `/tmp/orthros-scratch/<task>/`.

## Backups (restic)

A snapshot of everything that is not disposable is taken every night (`orthros-backup.timer`): `data/`,
`backups/manual/`, the Git repository (`.git`, with the commits and branches not yet pushed), the local notes and the
services' state in `/var/lib`. Identical data is stored once: a snapshot costs only what changed. Everything goes
through `tools/backup.sh`:

```sh
tools/backup.sh snapshot -m "before updating bfme2"            # an on-demand snapshot (kept)
tools/backup.sh list                                           # the history
tools/backup.sh diff <older> <newer>                           # what changed between two snapshots
tools/backup.sh restore latest /srv/orthros/data/games/bfme2   # put a folder back as it was
tools/backup.sh restore <id> <path> --to /tmp/orthros-scratch/r   # or as a copy, beside it
```

Details (content, retention, password, full restore): [backups.md](backups.md).

## Accounts, libraries and saves

`--accounts <dir>` turns accounts on: the directory holds the SQLite database and must be persistent, never inside the
served tree (`/var/lib/private/orthros/accounts` on the reference deployment). With accounts:

- saves are copied to the server and found again on another device; synchronisation checks changes and asks the player
  on a conflict; the history keeps up to 20 versions per game; only profiles and saves travel, never game files;
- each player sees the games of their library, given by access codes, groups and invitation links managed on the
  `/admin` page by the accounts named with `--admins <name,...>`; a visitor who enters a code without an account gets a
  guest account, tied to the browser, which can be given a name later; `--open` offers every game to everyone;
- a signed-in player's favourite and hidden games are kept on the account.

There is no password recovery by e-mail yet.

`--share-origin <https://name>` gives the public address the invitation links name, when the server is behind a front.

### Sign-in with Google (optional)

In the Google Cloud console, create an OAuth consent screen (external, scopes `openid`, `email`, `profile`), then an
OAuth client of type "Web application" whose authorised redirect URI is `<public origin>/api/account/google/callback`.
A site also served under another name by a front proxy that sends `X-Forwarded-Host` (the reference deployment's
Cloudflare Worker) keeps its accounts and cookies under that name, and Google comes back to it: register that name's
callback too, otherwise Google answers `redirect_uri_mismatch`. Write `{ "clientId": "…", "clientSecret": "…" }` to
`google.json` beside the accounts database (readable by the service only): the "Continue with Google" button appears
without a restart, and disappears if the file is removed.

### Messages to the owner

The owner is told on WhatsApp (`src/server/owner-notice.js`) of:

- every new account: name, how it was made, how many accounts there are; a guest account counts once it takes a name;
- every access code used (typed, or by an invitation link): the code, its note (its games when it has none), by whom — a
  visitor without an account included —, its uses so far. A player's first use only; a refused code is not told.

One message at once, then at most one a minute with what happened in the meantime. An account made from this machine
without going through the site (`http://127.0.0.1:8095`: the test tools) is marked `internal` in the database: no message
about it nor the codes it uses, not in the total. Settings, for both, in `/etc/orthros.env` (root, 0600,
read by `orthros.service`): `ORTHROS_SIGNUP_NOTICE_URL` (a bot answering `POST /api/send` `{ chatId, text }`),
`ORTHROS_SIGNUP_NOTICE_KEY`, `ORTHROS_SIGNUP_NOTICE_CHAT`; without them nothing is sent.

## Hot packs

The browsers of Windows games' players leave the pack of a game's hottest translated code they made here and read it back at
their next visits ([hot-pack.md](hot-pack.md)): `--hot-code <dir>` (by default `<learn>/../hotcode`; none without `--learn`, or
with `--hot-code off`), 1 GB at most. It can be emptied at any time: each browser leaves its own again.

## Frozen builds

Every page loads all its code from one frozen version of the tree, `/b/<id>/src/...`, chosen when it loads
([builds.md](builds.md)): a deployment during a game (a merge into the served tree, a restart) never mixes two
versions in one session. The server keeps these versions in `--builds <dir>` (by default `<learn>/../builds`; none
without `--learn`, or with `--builds off`), serves them immutable, and keeps for 7 days those still in use.

The channel decides which version players get (`node tools/ops/build-channel.mjs <command>`, no restart needed):

- `restart` (default): the tree's version when the server started — a merge reaches players at the next restart,
  together with the server's code;
- `auto`: the tree's latest version — each merge reaches the next page load;
- `promote [<id>]`: a pinned ("stable") version until the next promotion; `promote <id>` of a kept version rolls back.

`status` shows the channel and the kept versions. `?channel=main` in a page's address (kept by a cookie,
`?channel=stable` to go back) gives that page the tree's latest version whatever the channel.

Before a restart onto a version that changes the snapshots' key, `node tools/ops/snapshots-ahead.mjs --learn
/var/lib/orthros/learn --out <scratch dir> --install`, from the new tree, makes the shared snapshots ahead
([snapshot.md](snapshot.md), "Made ahead of a deploy"): nobody starts cold after it.

## Shared machine budget

Test browsers (headless Chromium with a software GPU) are the heavy part of the work. On a shared machine, start them
through `tools/with-browser-slot.sh <command>`: it waits for a free slot (3 at most), a reasonable load, enough memory
and disk (`tools/mem-check.sh`, `tools/disk-check.sh`), and runs the browser in a memory-limited scope.

## Diagnostics (`tools/headless.mjs <manifest | folder>`)

- Scenarios: `--input "t:click:x,y;…"` (steps `click`, `rclick`, `move`, `down`/`up`, `key`, `text`, `shot`, anchors
  `waitframe:min,max` / `waitpixel` / `waitfps`, relative times `+t` from the first frame), `tools/scenarios/`.
- Measurement: `--gl-discard` (CPU only), `--frames-from s` (frame time percentiles), `--profile s:n` (the worker's
  profile, the hot entries' callers, the regions' instruction mix; `--profile-list N`: their listing), `--jit-profile`
  (transitions, chaining, fast API calls by API and call site).
- Slow frames: each `mark:<name>` step opens a phase; the previous one (and the last, `end`) gets a `[frames]` report —
  frames over 33 / 40 / 50 ms per minute, percentiles, time by category (guest code, API, draws, JIT, GL programs,
  textures, reads, waits, late wake-ups…) of all frames and of the slow ones, the worst frames; `--phases <file>` writes
  them as JSON ([frame-accounting.md](frame-accounting.md)).
- Players' telemetry: `node tools/dev/telemetry-report.mjs <telemetry dir> [--from YYYY-MM-DD] [--to …] [--bench [name]]`
  (machine, version, rendering mode, 20 s summaries: percentiles, slow frames, draws and GL calls per frame, GPU time per
  frame when the browser measures it, the render worker's waits; `bench` measurements and their comparison).
- Slow networks ([slow-network.md](slow-network.md)): `--net <ms>:<Mbit/s>` simulates a player's link (85 KB/s:
  `50:0.68`, 1 MB/s: `50:8`, 5 MB/s: `50:40`), `--net-trace <file>` logs every range served; the standard thin-link
  check: `node tools/check/slow-net-check.mjs --bench vicecity-drive,bfme2-skirmish --speeds 85k,1m,5m --learn-from <copy
  of the server's learn folder> --games-dir data/games` (fresh profile, phase times, bytes asked / in the background).
- Measurements on a real machine ([real-machine-bench.md](real-machine-bench.md)): open a measurement link in Chrome
  (`/?bench=bfme2-skirmish`, `?bench=vicecity-drive`, `?bench=rotwk-skirmish`, `?bench=bfme1-skirmish`), click "Start
  the measurement", leave the mouse and keyboard alone until the summary; the results go to the server's telemetry.
  Scenarios: `tools/scenarios/bench/` (check them with the harness: `--ui --bench <name> --telemetry <dir>`;
  `--input-file <file>` plays a scenario file).
- Rendering: `--capture-at @s` (one frame: each draw's states, textures, GPU ↔ guest memory coherence;
  `--capture-draws`: the target after each draw), `--gl-validate` (GL state cache, approximated states),
  `--dump-shaders`.
- Logs `--log kinds`: `api`, `apisite` (each call site's first calls), `com` / `comx` (COM without the per-draw calls),
  `file`, `filectx`, `procctx`, `reg`, `cpuid`, `debug` / `debugctx` (the game's messages), `gfx`, `tex`, `jit`, `video`
  (videos and sound files read by DirectShow or MCI: [media-playback.md](media-playback.md)).
- Tools: `tools/check/vfs-check.mjs` (bytes served), `tools/bench/sse-bench.mjs`, `tools/bench/x87-bench.mjs`,
  `tools/bench/chain-bench.mjs`, `tools/dev/jit-dump.mjs` (the WebAssembly emitted per instruction).

## Turning the WebGL optimisations off without a deploy (since 2026-12-25)

The renderer's draw merging, uniform buffers and shader optimiser were released without ever having run on a Windows GPU
here. If players see wrong pictures or errors (`node tools/dev/telemetry-report.mjs /var/lib/orthros/telemetry --perf`:
`optFallbacks` and `glErrors` must stay 0), write `/var/lib/orthros/learn/gl-overrides.json`; no restart, the next page load of
a game takes it:

- everyone back to the earlier renderer: `{"legacy": true}`
- one kind of GPU: `{"byClass": {"integrated": {"legacy": true}}}` (`software`, `integrated`, `discrete`, `unknown`)
- by name: `{"rules": [{"id": "uhd", "match": "Intel.*UHD", "legacy": true}]}`

`batch: false` also stops the plain merges of before: slower than `legacy`. Check with `curl -s 127.0.0.1:8095/api/config`; a file
that does not parse is reported in the journal and the last good one stays. Delete the file to turn everything back on.

The learned GL programs are converted at a change of `PROGRAM_GLSL_VERSION` with the service stopped (running, it writes its
own list over the converted one): `node tools/dev/migrate-programs.mjs /var/lib/orthros/learn --corpus <captures> --write`, then no
`*.tmp` left there and the files given back to the service's user (`chown --reference=<an untouched file there> programs2-*.json`).
