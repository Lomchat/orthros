#!/bin/sh
# Build the Minecraft ports' web client from its pinned sources with Orthros' patches (docs/browser-ports.md,
# "Minecraft ports") into a release data/engines/<id>/ — the way its authors build their self-host release (Node 22,
# pnpm install, pnpm build), in a Docker container capped in memory, under the project's one-compile-at-a-time lock.
#   sources:  data/engines/src/minecraft-web-client-<tag>.tar.gz (lock.json "sources", checked by its SHA-256)
#   patches:  tools/minecraft/src-patches/*.patch, applied in name order with git apply (each must apply cleanly); a
#             patch of a dependency is a file patches/<name>[@<version>].patch they add (pnpm's format, dev.sh dep-patch):
#             package.json's patchedDependencies and the lockfile's hashes are derived from those files in the build
#             (dep-patches.mjs: nothing else in the lockfile may move), the install stays --frozen-lockfile
#   pinned:   the sound map (lock.json soundsMap: the self-host release's dist/sounds.js, from an installed release) in
#             generated/sounds.js; with a renderer patch, its worker bundles rebuilt from the patched sources
#             (renderer-workers.mjs, lock.json renderer)
#   work:     /tmp/orthros-scratch/mcbuild/work (or --work <dir>) — the patched tree and its node_modules, kept between
#             builds (a fresh tree each build, node_modules, the pnpm store and the tools' caches reused); the network is
#             used by pnpm install and the client's own build steps (the game's jar for its worldgen data)
# The built dist/ is installed by install-engine.mjs (brotli copies, release.json with the patches' digests). An installed
# release is never overwritten: a new id for every change (players' browsers keep a release's files for good).
# Usage: sh tools/minecraft/build.sh <release id> [--engines-dir <dir>] [--no-install] [--work <dir>]
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
id=${1:?usage: build.sh <release id> [--engines-dir <dir>] [--no-install] [--work <dir>]}; shift
# (a git worktree has no data/: the live one's, read only)
data=$root/data; [ -d "$data/engines" ] || data=/srv/orthros/data
base=/tmp/orthros-scratch/mcbuild
engines=$data/engines install=1 work=$base/work
while [ $# -gt 0 ]; do
  case $1 in
    --engines-dir) engines=$2; shift 2 ;;
    --no-install) install=; shift ;;
    --work) work=$2; shift 2 ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
case $id in minecraft-web-client-*) ;; *) echo "a release id starts with minecraft-web-client-" >&2; exit 2 ;; esac
[ -z "$install" ] || [ ! -e "$engines/$id" ] || { echo "$engines/$id: installed already (a new id for a new build)" >&2; exit 1; }
. "$root/tools/minecraft/lib.sh"
# (one compile at a time for the whole project, and only with memory to spare: CLAUDE.md "Memory budget")
exec 8>/tmp/orthros-heavy-build.lock; flock 8
"$root/tools/mem-check.sh" -w "${ORTHROS_BUILD_MEM_MIN_GB:-20}"
"$root/tools/disk-check.sh"
tag=$(mc_lock tag); commit=$(mc_lock commit)
tarball=$data/engines/src/minecraft-web-client-${tag#v}.tar.gz
[ -f "$tarball" ] || tarball=$engines/src/minecraft-web-client-${tag#v}.tar.gz
[ -f "$tarball" ] || { echo "$tarball missing: node tools/minecraft/install-engine.mjs fetches it" >&2; exit 1; }
[ "$(mc_sha "$tarball")" = "$(mc_lock sources.sha256)" ] || echo "warning: $tarball differs from the lock's SHA-256 (GitHub's generated archive): building it all the same" >&2
mkdir -p "$base" "$(dirname "$work")"
git_() { git -C "$work" -c user.name=orthros -c user.email=orthros@localhost "$@"; }
# ---- a fresh tree: the pinned sources (a git repository at that state), then each patch — node_modules kept
keep=$work.node_modules
if [ -d "$work/node_modules" ]; then command rm -rf "$keep"; command mv -f "$work/node_modules" "$keep"; fi
command rm -rf "$work"; mkdir -p "$work"
tar -xzf "$tarball" -C "$work" --strip-components=1
git_ init -q && git_ add -A && git_ commit -q -m "minecraft-web-client $tag ($commit)"
for p in "$root"/tools/minecraft/src-patches/*.patch; do
  [ -e "$p" ] || continue
  git_ apply --index "$p" || { echo "patch $(basename "$p") does not apply" >&2; exit 1; }
  echo "applied $(basename "$p")"
done
# (the patched tree committed: tools/minecraft/dev.sh clones it — a change made there is a patch on top of these)
git_ commit -q --allow-empty -m "Orthros' patches (tools/minecraft/src-patches)"
if [ -d "$keep" ]; then command mv -f "$keep" "$work/node_modules"; fi
mc_sounds_map "$work" "$data/engines" "$engines"
mc_renderer_scripts "$work" "$data/engines" "$engines"
# ---- install and build, as its own release workflow does (.github/workflows/build-zip.yml), capped in memory
mc_container "$work" deps install build workers
mc_check_dist "$work/dist"
# (the dependency patches' declarations, derived in the build, are part of the tree dev.sh clones)
git_ add -A
git_ diff --cached --quiet || git_ commit -q -m "Dependency patches declared (tools/minecraft/dep-patches.mjs)"
echo "built: $work/dist"
[ -n "$install" ] || exit 0
node "$root/tools/minecraft/install-engine.mjs" --dist "$work/dist" --id "$id" --engines-dir "$engines" --patches-dir "$root/tools/minecraft/src-patches"
