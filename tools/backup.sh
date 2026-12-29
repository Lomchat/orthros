#!/usr/bin/env bash
# Orthros backups (docs/backups.md): restic snapshots of everything here that is not disposable — data/ (games,
# engines, installers, Wine prefix, corpus, proofs), backups/manual/, the Git repository with its unpushed commits and
# branches, the local notes (CLAUDE.md, DECISIONS.md, STATUS.md), the working tree's uncommitted changes — and of the
# live services' state in /var/lib, into the repository BACKUP_ENV names (here, a private bucket outside this machine;
# backups/restic/ without that file). Content-addressed and deduplicated: a file is stored once,
# whatever the number of snapshots holding it; a snapshot costs what changed since the last one.
#
# Usage (as root): tools/backup.sh <command> [...]
#   setup                      once: the password, the repository, the nightly timer (run again: nothing redone)
#   snapshot [-m <note>]       a snapshot now (tag manual: kept 14 days, then like the others); the note is a tag too
#   daily                      the timer's run: a snapshot (tag daily), then the retention policy
#   list                       the snapshots
#   diff <a> <b>               what changed between two snapshots (ids, or latest)
#   find <pattern>             the snapshots holding files whose name matches (a deleted file's history)
#   ls <snapshot> <path>       the files under <path> in a snapshot
#   restore <snapshot> <path> [--to <dir>] [--yes]
#                              <path> (file or folder, absolute or relative) as it was in the snapshot: in place — the
#                              current state snapshotted first (tag pre-restore), files added since removed, asked first
#                              unless --yes —, or copied to <dir>/<absolute path> with --to (nothing in place touched)
#   mount [<dir>]              every snapshot browsable as plain files (FUSE; default backups/mnt; Ctrl-C unmounts)
#   check [--full]             the repository's integrity (its structure and 1 % of the data, or all of the data)
#   forget                     the retention policy alone
#   restic <args...>           any other restic command on this repository
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
# the shared Minecraft servers: each folder there that has its console (rcon.py) and its unit's file, minecraft-<name>.service
declare -A SHARED=()
for unit in "${ORTHROS_SHARED_DIR:-/srv/minecraft_servers}"/*/minecraft-*.service; do
  dir=$(dirname "$unit"); [ -x "$dir/rcon.py" ] && SHARED["$dir"]=$(basename "$unit" .service)
done
WORLDS=${ORTHROS_WORLDS_DIR:-/var/lib/private/orthros-minecraft}
# Where the repository is and what opens it, outside Git (docs/backups.md "Repository"): ORTHROS_RESTIC_REPOSITORY,
# ORTHROS_RESTIC_PASSWORD_FILE, and the storage's own variables, exported.
BACKUP_ENV=${ORTHROS_BACKUP_ENV:-/root/.config/orthros/backup.env}
# shellcheck disable=SC1090
if [ -r "$BACKUP_ENV" ]; then . "$BACKUP_ENV"; fi
export RESTIC_REPOSITORY=${ORTHROS_RESTIC_REPOSITORY:-$ROOT/backups/restic}
export RESTIC_PASSWORD_FILE=${ORTHROS_RESTIC_PASSWORD_FILE:-$ROOT/backups/restic-password}
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-$ROOT/backups/cache}
export GOMAXPROCS=${GOMAXPROCS:-4} # (a shared server: restic's hashing and compression on 4 cores at most)
HOST=orthros                       # (one name whatever the machine's: the retention and the parent snapshot by it)

# What a snapshot holds. The repository's folder is whole but for the disposable (build/, node_modules/, generated
# tests, agent worktrees) and the backups themselves; the services' state but for caches remade on demand, the frozen
# builds of the page's code (docs/builds.md: copies of the tree for the sessions in progress, the live one cut again at
# the server's start — a restored stable pin goes back to auto) and the linked game trees their runners rebuild at each
# start. The Minecraft private worlds (orthros-minecraft@) are read while their servers are told to write nothing
# (worlds_hold below), their players playing on. The shared Minecraft servers (/srv/minecraft_servers: FC2M2 in
# server_pc, Atelier, any other put there; settings also in that folder's Git repository): their worlds, settings and
# plugins, read while each server is told to write nothing
# (save-off, then save-all flush, through its RCON; save-on again whatever happens — shared_hold below): a whole world in
# every snapshot, its players never stopped.
SOURCES=("$ROOT" /var/lib/private/orthros /var/lib/private/orthros-goldsrc /var/lib/orthros-openmw /etc/orthros-openmw.env
  "$WORLDS"
  /etc/orthros-minecraft-builder.env /etc/systemd/system/orthros-minecraft-builder.service
  /etc/systemd/system/orthros.service /etc/systemd/system/orthros-snapshot-jobs.service
  /etc/systemd/system/orthros-goldsrc@.service /etc/systemd/system/orthros-openmw@.service /etc/systemd/system/orthros-minecraft@.service
  /etc/systemd/system/orthros-backup.service /etc/systemd/system/orthros-backup.timer)
for dir in "${!SHARED[@]}"; do SOURCES+=("$dir" "/etc/systemd/system/${SHARED[$dir]}.service"); done
EXCLUDES=("$ROOT/build" "$ROOT/node_modules" "$ROOT/tests/generated" "$ROOT/.claude/worktrees"
  "$ROOT/backups/restic" "$ROOT/backups/cache" "$ROOT/backups/mnt" "$ROOT/backups/restore-*" "$ROOT/backups/restic-password"
  /var/lib/private/orthros/brcache /var/lib/private/orthros/covers /var/lib/private/orthros/builds /var/lib/private/orthros/hotcode
  "/srv/minecraft_servers/*/cache" "/srv/minecraft_servers/*/*.jar.bak"
  '/var/lib/private/orthros-goldsrc/*/game' '/var/lib/orthros-openmw/*/gamedata')
# Retention (owner, 2026-12-20, D199): every snapshot of the last 14 days (manual ones included), then one a day for 7
# days, one a week for 4 weeks, one a month for 6 months; those taken before a restore, always. Manual snapshots used to
# be kept forever: 136 of 148 on 2026-12-20, ~20 GB of the repository.
KEEP=(--keep-within 14d --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --keep-tag pre-restore)

die() { echo "backup: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" = 0 ] || die "run as root (the services' state is readable by root only)"; }
has_repo() { case $RESTIC_REPOSITORY in /*) [ -f "$RESTIC_REPOSITORY/config" ] ;; *) restic cat config >/dev/null ;; esac; }
need_repo() { has_repo || die "no repository in $RESTIC_REPOSITORY, or it does not answer: tools/backup.sh setup"; }

# The shared servers' worlds held still while they are read: the server keeps playing, writes nothing to disk until save-on (what its
# players do meanwhile is saved then). Skipped when the server is not running (its files are then whole) or its RCON does
# not answer (the snapshot reads the files as they are, as before). save-on is sent on every way out of the script.
SHARED_HELD='' WORLDS_HELD='' STAGE=''
# (every way out of the script — an error, Ctrl-C, systemd's stop — gives the servers their saves back and removes a restore's stage)
on_exit() { [ -n "$SHARED_HELD" ] && shared_release; [ -n "$WORLDS_HELD" ] && worlds_release; [ -n "$STAGE" ] && rm -rf "$STAGE"; return 0; }
trap on_exit EXIT; trap 'exit 130' INT; trap 'exit 143' TERM
shared_hold() {
  local dir out
  for dir in "${!SHARED[@]}"; do
    [ -x "$dir/rcon.py" ] && systemctl is-active --quiet "${SHARED[$dir]}" || continue
    out=$(cd "$dir" && timeout 20 ./rcon.py save-off 2>&1) || { echo "backup: ${SHARED[$dir]}'s RCON did not answer ($out): its world read as it is" >&2; continue; }
    SHARED_HELD="$SHARED_HELD $dir"
    out=$(cd "$dir" && timeout 120 ./rcon.py 'save-all flush' 2>&1) || true
    case $out in *'Saved the game'*) echo "backup: ${SHARED[$dir]} saved, holding its world still" >&2 ;;
      *) echo "backup: ${SHARED[$dir]}'s save-all flush answered: $out" >&2 ;; esac
  done
}
shared_release() {
  local dir dirs=$SHARED_HELD; SHARED_HELD=''
  for dir in $dirs; do (cd "$dir" && timeout 20 ./rcon.py save-on >/dev/null 2>&1) || echo "backup: ${SHARED[$dir]}'s save-on failed: send it by hand ($dir/rcon.py save-on)" >&2; done
}

# The Minecraft private worlds held the same way, through their managers (tools/minecraft/worlds.mjs POST /backup, on the
# loopback port each writes in its state folder's control.json): a manager that does not answer runs no world, or its
# worlds are read as they are. It gives them their saves back by itself 15 minutes later, should this script be killed.
worlds_hold() {
  local file port out
  for file in "$WORLDS"/*/control.json; do
    [ -f "$file" ] || continue
    port=$(python3 -c 'import json, sys; print(int(json.load(open(sys.argv[1]))["port"]))' "$file" 2>/dev/null) || continue
    WORLDS_HELD="$WORLDS_HELD $port"
    out=$(curl -sS -m 40 -X POST -d '{"hold":true}' "http://127.0.0.1:$port/backup" 2>&1) || { echo "backup: the private worlds' manager on $port did not answer ($out)" >&2; continue; }
    echo "backup: private worlds held still while they are read: $out" >&2
  done
}
worlds_release() {
  local port ports=$WORLDS_HELD; WORLDS_HELD=''
  for port in $ports; do curl -sS -m 40 -X POST -d '{"hold":false}' "http://127.0.0.1:$port/backup" >/dev/null 2>&1 || echo "backup: the private worlds' manager on $port did not answer: it gives its worlds their saves back by itself" >&2; done
}

snapshot() { # <tag> [note]
  local tag=$1 note=${2:-} src args=()
  for src in "${SOURCES[@]}"; do [ -e "$src" ] && args+=("$src"); done
  for src in "${EXCLUDES[@]}"; do args+=(--exclude "$src"); done
  args+=(--host "$HOST" --tag "$tag")
  [ -n "$note" ] && args+=(--tag "note:${note//,/;}")
  # (exit 3: some files unreadable — gone while read, say — and the snapshot saved without them)
  shared_hold; worlds_hold
  local rc=0
  # (half an hour at most: the worlds are held still meanwhile, and a storage that stopped answering must not keep them so)
  nice -n 10 ionice -c 3 timeout --foreground -k 60 1800 restic backup "${args[@]}" || rc=$?
  [ -n "$SHARED_HELD" ] && shared_release
  worlds_release
  [ $rc = 0 ] && return 0
  [ $rc = 3 ] || return $rc; echo "backup: snapshot saved, some files unreadable (above)" >&2
}

# (restic 0.16's diff takes ids only: latest made the newest snapshot's)
snap_id() {
  if [ "$1" = latest ]; then
    restic snapshots --host "$HOST" --json | python3 -c 'import json, sys; s = json.load(sys.stdin); print(max(s, key=lambda x: x["time"])["id"] if s else "")'
  else echo "$1"; fi
}

forget() { restic forget --host "$HOST" --group-by host "${KEEP[@]}" --prune; }

restore() { # <snapshot> <path> [--to <dir>] [--yes]
  [ $# -ge 2 ] || die "usage: restore <snapshot> <path> [--to <dir>] [--yes]"
  local snap=$1 target to='' yes=0 src
  target=$(realpath -m "$2"); shift 2
  while [ $# -gt 0 ]; do
    case $1 in --to) to=$(realpath -m "$2"); shift 2 ;; --yes) yes=1; shift ;; *) die "restore: unknown option $1" ;; esac
  done
  if [ -n "$to" ]; then
    mkdir -p "$to"
    restic restore "$snap" --target "$to" --include "$target"
    [ -e "$to$target" ] || [ -L "$to$target" ] || die "$target: not in snapshot $snap"
    echo "restored to $to$target"; return
  fi
  # (staged beside the data, the same disk: a whole game restored without crossing disks, then synchronized)
  STAGE="$ROOT/backups/restore-$(date +%Y%m%d-%H%M%S)" # (removed on the way out: on_exit)
  restic restore "$snap" --target "$STAGE" --include "$target"
  src="$STAGE$target"
  [ -e "$src" ] || [ -L "$src" ] || die "$target: not in snapshot $snap"
  local from=$src into=$target
  if [ -d "$src" ] && [ ! -L "$src" ]; then from="$src/"; into="$target/"; fi
  local changes
  changes=$(rsync -aHAX --delete --dry-run --itemize-changes "$from" "$into" 2>/dev/null || true)
  if [ -e "$target" ] && [ -z "$changes" ]; then echo "$target: already as in snapshot $snap"; return; fi
  echo "$target will be as in snapshot $snap — $(printf '%s\n' "$changes" | grep -c . || true) change(s):"
  printf '%s\n' "$changes" | head -20
  if [ "$yes" != 1 ]; then
    [ -t 0 ] || die "in place without --yes needs a terminal (or --to <dir> for a copy)"
    read -r -p "Replace? [y/N] " answer; [ "$answer" = y ] || [ "$answer" = o ] || die "nothing changed"
  fi
  snapshot pre-restore "before restoring $target from $snap"
  mkdir -p "$(dirname "$target")"
  rsync -aHAX --delete "$from" "$into"
  echo "$target restored from snapshot $snap (the state before: the newest snapshot tagged pre-restore)"
}

setup() {
  mkdir -p "$ROOT/backups"; chmod 700 "$ROOT/backups"
  if [ ! -s "$RESTIC_PASSWORD_FILE" ]; then
    (umask 077; openssl rand -base64 33 > "$RESTIC_PASSWORD_FILE")
    echo "password written to $RESTIC_PASSWORD_FILE (keep a copy elsewhere: without it the snapshots are unreadable)"
  fi
  has_repo || restic init
  cat > /etc/systemd/system/orthros-backup.service <<EOF
# Written by $ROOT/tools/backup.sh setup (docs/backups.md)
[Unit]
Description=Orthros nightly restic snapshot (docs/backups.md)
After=local-fs.target network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$ROOT/tools/backup.sh daily
Nice=19
IOSchedulingClass=idle
CPUSchedulingPolicy=batch
Environment=GOMAXPROCS=4
EOF
  cat > /etc/systemd/system/orthros-backup.timer <<EOF
# Written by $ROOT/tools/backup.sh setup (docs/backups.md)
[Unit]
Description=Orthros nightly restic snapshot (docs/backups.md)

[Timer]
OnCalendar=*-*-* 04:40:00
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now orthros-backup.timer
  systemctl list-timers orthros-backup.timer --no-pager
}

cmd=${1:-}; [ $# -gt 0 ] && shift
case $cmd in
  setup) need_root; setup ;;
  snapshot)
    need_root; need_repo; note=''
    while [ $# -gt 0 ]; do case $1 in -m) note=$2; shift 2 ;; *) die "snapshot: unknown option $1" ;; esac; done
    snapshot manual "$note" ;;
  # (unlock first: a restic command killed mid-run leaves its lock, and forget's prune needs the repository to itself;
  # unlock only removes locks whose process is gone, never a live command's)
  daily) need_root; need_repo; snapshot daily; restic unlock; forget ;;
  list) need_repo; restic snapshots --host "$HOST" ;;
  diff) need_repo; [ $# -eq 2 ] || die "usage: diff <a> <b>"; restic diff "$(snap_id "$1")" "$(snap_id "$2")" ;;
  find) need_repo; [ $# -ge 1 ] || die "usage: find <pattern>"; restic find --host "$HOST" "$@" ;;
  ls) need_repo; [ $# -eq 2 ] || die "usage: ls <snapshot> <path>"; restic ls --recursive "$1" "$(realpath -m "$2")" ;;
  restore) need_root; need_repo; restore "$@" ;;
  mount) need_repo; dir=${1:-$ROOT/backups/mnt}; mkdir -p "$dir"; echo "snapshots under $dir/snapshots/ (Ctrl-C to unmount)"; restic mount "$dir" ;;
  check) need_repo; if [ "${1:-}" = --full ]; then restic check --read-data; else restic check --read-data-subset=1%; fi ;;
  forget) need_root; need_repo; forget ;;
  restic) need_repo; restic "$@" ;;
  *) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; [ -z "$cmd" ] || exit 2 ;;
esac
