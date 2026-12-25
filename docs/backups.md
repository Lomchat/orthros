# Backups (restic)

Everything here that cannot be regenerated has one copy on this machine's disks. Since 2026-10-26 a restic repository
keeps its history: a file deleted or changed by mistake — a game's file, a manifest, an engine release, a player's
world, a local note — comes back as it was on any snapshot's date. `tools/backup.sh` is the only entry point (its
header lists the commands); the README's « Sauvegardes » section is the short version of this page.

## What a snapshot holds

| Source | What | Left out (and why) |
|---|---|---|
| `/srv/orthros` | `data/` (games, engines and their pinned sources, installers, Wine prefix, corpus, proofs), `backups/manual/`, `.git` (every commit and branch, the unpushed ones too), the local notes `CLAUDE.md`, `DECISIONS.md`, `STATUS.md`, `STATUS-history.md` (outside Git), the working tree and its uncommitted changes, `.charon-uploads/` | `build/`, `node_modules/`, `tests/generated/`, `.claude/worktrees/` (disposable or rebuilt); `backups/restic`, `backups/cache`, `backups/mnt`, `backups/restore-*`, the password file (the backups themselves) |
| `/var/lib/private/orthros` | the server's accounts (players' cloud saves, Google sign-in configuration), learned data (orders, GL programs, snapshots), telemetry, `minecraft-packs/` (the Minecraft servers' resource packs the manifests declare, kept as fetched: docs/browser-ports.md "Resource packs") | `brcache/` and `covers/`: precompressed copies of the games' files and light covers, remade on demand; `hotcode/`: the packs of translated code browsers leave (docs/hot-pack.md), left again by the browser that has them |
| `/var/lib/private/orthros-goldsrc` | the GoldSrc dedicated servers' state | `*/game`: the linked game trees, rebuilt at each start |
| `/var/lib/orthros-openmw` | the OpenMW gateways' worlds, accounts, operator credentials, configuration | `*/gamedata`: the linked game trees, rebuilt at each start |
| `/var/lib/private/orthros-minecraft` | the Minecraft private worlds (each account's world folders: `orthros-world.json` and the game server's files; a deleted world, renamed `*.deleted-<time>`, until the manager's next start removes it). Read while nothing writes them: the manager holds the saves of the worlds being played (`POST /backup` on its loopback port, which it writes in its state folder's `control.json`: `save-off`, then `save-all flush`, on each) and gives them back on every way out of the script — by itself after 15 minutes, should the script be killed —; their players keep playing — the land they leave meanwhile is written later; the game still writes the creatures of a chunk they leave, its own limit: seen on 2026-12-24, 2 to 5 files in 15 s of flight against 10 to 14, none of them blocks —; a paused world is on the disk already | |
| `/srv/minecraft_servers/server_pc` | FC2M2, the shared Minecraft server (Paper, `minecraft-pc.service`): its world, settings (`server.properties` with its RCON password: the repository is encrypted), plugins and their data, logs, `paper.jar` and its libraries. Read while the server writes nothing: `save-off`, then `save-all flush`, through its RCON, and `save-on` again on every way out of the script, a failure or Ctrl-C included — its players keep playing, what they do meanwhile is saved at `save-on`. A whole world in every snapshot; when the server is stopped its files are whole anyway, and when its RCON does not answer the files are read as they are (said in the log) | `cache/` (Paper's patched server jar, remade at start), `*.jar.bak` (the 1.21.11 jar, also in `../backups/server_pc-1.21.11-2026-12-10.tar.gz`) |
| `/etc` | `orthros-openmw.env`, the `orthros*` systemd units and `minecraft-pc.service` | |

Repository: `backups/restic/` (same NVMe disk as `data/`), password `backups/restic-password` (root, 0600), cache
`backups/cache/`. `backups/` is mode 0700 and ignored by Git (`/backups`, no trailing slash: a link of that name is
ignored too).

Restic stores content in deduplicated, compressed, encrypted chunks: a file present in every snapshot is stored once,
and a snapshot costs only the chunks that changed since the previous one. Game data is already compressed (BIG, BSA,
WAD archives), so the repository is about the size of what it holds. Measured on 2026-10-26 (restic 0.16.4, 4 cores):
the first snapshot read 114,691 files, 72.9 GiB (the hard-link copy of four games and duplicated installers counted
again), of which 29.9 GiB of distinct content, stored as 22.3 GiB, in 3 min 43 s; the next one, nothing changed but a
few state files, 5.6 s and 87 KiB. On 2026-12-20, the first snapshot with FC2M2 (a new set of paths: no parent snapshot,
every file read again) read 259,653 files, 121.4 GiB, in 3 min 16 s, and added 1.21 GiB (869 MiB stored); FC2M2's world
was held still that long. A nightly run with a parent takes about 2 minutes.

## Schedule and retention

`orthros-backup.timer` runs `tools/backup.sh daily` every night at 04:40 (up to 15 min later; `Persistent=true`: a run
missed while the machine was off happens at boot): a snapshot tagged `daily`, then the retention policy and a prune.
Kept (since 2026-12-20, D199): every snapshot of the last 14 days, those `manual` (taken by hand) included, then one per
day for 7 days, one per week for 4 weeks, one per month for 6 months, and always those tagged `pre-restore` (taken
automatically before an in-place restore). A manual snapshot older than 14 days goes like the others: it was kept
forever until then (136 of 148 snapshots, about 20 GB of the repository on that day). The service runs
niced (`Nice=19`, idle I/O, batch CPU) on 4 cores at most (`GOMAXPROCS=4`): this machine is shared.

`systemctl list-timers orthros-backup.timer` shows the next run; `journalctl -u orthros-backup` the last ones. A run
that finds a file unreadable (gone while read) still saves the snapshot (restic's exit 3) and says so in the journal.

## Using it (as root)

```sh
tools/backup.sh snapshot -m "before replacing bfme2's patch"   # before any hand change in data/ or the services' state
tools/backup.sh list                                          # the snapshots: id, date, tags (the note is a tag "note:…")
tools/backup.sh diff 1a2b3c4d latest                          # +/-/M per file between two snapshots
tools/backup.sh find manifest.json                            # every snapshot holding a file of that name, with its path
tools/backup.sh ls latest /srv/orthros/data/games/bfme1       # a folder's files in a snapshot
tools/backup.sh mount                                         # all snapshots as plain folders under backups/mnt/ (Ctrl-C)
```

Restoring:

- **A copy beside, nothing touched**: `tools/backup.sh restore <id|latest> <path> --to /tmp/orthros-scratch/restore`
  writes `<dir>/<absolute path>` (the scratch budget applies: a whole game can be 10 GB — prefer a single folder).
- **In place** ("revert"): `tools/backup.sh restore <id|latest> <path>` restores the snapshot's `<path>` into a stage
  under `backups/` (the same disk as `data/`), shows the changes (`rsync --itemize-changes`) and asks; then it takes a
  `pre-restore` snapshot of the current state, and makes `<path>` exactly as it was — files added since are removed
  (`rsync -aHAX --delete`). `--yes` skips the question (scripts, agents: only after reading the change list). The
  stage is removed at the end. A restore can therefore always be undone with the newest `pre-restore` snapshot.
- **A service's state** (e.g. an OpenMW world): stop its unit first (`systemctl stop orthros-openmw@<manifest>`), restore,
  start it again — a running service would overwrite or not see the restored files.
- **One player's Minecraft private world**, everybody else playing on (`M=http://127.0.0.1:25580`, the manifest's
  `minecraft.worlds.control`; its worlds are in `/var/lib/private/orthros-minecraft/<manifest>/worlds/<account>/<world id>`):
  1. Find it: `curl -s $M/inventory | python3 -m json.tool` lists every world with its name, its player's name, when it was
     last played and its folder (`dir`). One its player deleted is not there: `tools/backup.sh mount`, then in another
     terminal `grep -l '"player": "<name>"' backups/mnt/snapshots/<date>/var/lib/private/orthros-minecraft/*/worlds/*/*/orthros-world.json`.
  2. Close it (its player, if in it, is told why; the world is saved, and for half an hour nothing is done in its folder: not
     opened, optimized, exported, renamed nor deleted — `busy`):
     `curl -s -X POST -d '{"begin":true}' $M/restore/<world id>` — not for a deleted one. `{"error":"running"}`: its server
     has not ended yet, the same call again.
  3. `tools/backup.sh restore <snapshot> <dir>`: the changes shown, then asked, and the present state kept in a
     `pre-restore` snapshot. A deleted world: the same command on the folder it had.
  4. `curl -s -X POST -d '{"begin":false}' $M/restore/<world id>`: the manager takes the folder in as it is now — for
     the account that has the world today, should another have had it then —, and its player can open it. `{"error":"owner"}`: something there is not the service's to write (the account's folder made
     again by the restore is root's): `chown -R --reference=<dir>/../.. <dir>/..`, then the same call again.
- **FC2M2's world** (`/srv/minecraft_servers/server_pc/world`): see who plays first (`./rcon.py list` in its folder),
  `systemctl stop minecraft-pc`, `tools/backup.sh restore <id> /srv/minecraft_servers/server_pc/world`, then
  `systemctl start minecraft-pc` (owners and modes come back as they were: `minecraft`). Checked on 2026-12-20: the
  whole folder restored with `--to` booted on a scratch port (Java 25, `server-port` changed, RCON off) and loaded its
  world and plugins without an error.
- **Everything after a disaster** (the folder deleted, the disk replaced): the repository lives on the same disk, so
  first recover `backups/` itself (see Limits); then
  `restic -r <repository> --password-file <file> restore latest --target /` puts every path back where it was.

Integrity: `tools/backup.sh check` (the repository's structure and a 1 % sample of the data, a minute or two);
`check --full` reads all of it. A run killed in the middle leaves a stale lock: `tools/backup.sh restic unlock`.
The nightly run does it itself before the retention (a lock left on 2026-12-01 blocked the prune until 2026-12-05).

## Limits — what this does not protect against

- **The disk's loss**: the repository is on the same NVMe disk as `data/` (the owner's choice: inside `/srv/orthros`).
  It covers deletion and modification by mistake (a person, an agent, a bad merge as on 2026-10-02), not a dead disk
  or a lost VPS. A second copy is one command away when wanted: `restic copy` into a repository elsewhere — the
  machine's other disk (`/`, sda) or another machine (SFTP / S3) — run after `daily`.
- **The password**: without `backups/restic-password` no snapshot can be read. Keep a copy outside this machine
  (a password manager): `cat /srv/orthros/backups/restic-password`.
- **Databases copied live**: SQLite files (OpenMW's `accounts.db`, …) are read while their service runs, with their
  `-wal` / `-shm` files; SQLite recovers such a copy in practice, but a restore of one is best done with the service
  stopped and checked after its start.
- Data under `build/` and `/tmp/orthros-scratch` is never kept: nothing irreplaceable goes there (CLAUDE.md, Layout).

## History

Before 2026-10-26: four folders `data_games`, `data_engines`, `data_installers`, `data_wine` at the repository's root,
the OpenMW state under `build/openmw` (erased by `make clean`), and as the only protection a hard-link copy of four
games' folders (`data_installers/game-library-backup`, made after the 2026-10-02 incident: it survived a deletion of
`data_games` but shared every file with it — a file changed in place was changed in the "backup" too). It was removed
once the first snapshot was checked. DECISIONS.md D105.

FC2M2 joined the snapshots on 2026-12-20 (owner, D198): until then its world's only copies were the manual archive
`/srv/minecraft_servers/backups/server_pc-1.21.11-2026-12-10.tar.gz`, made before its move to 26.3, and the plugins-only
copies beside it. Nothing leaves this server yet (owner, 2026-12-20): see Limits.
