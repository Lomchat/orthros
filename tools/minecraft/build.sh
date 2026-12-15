#!/bin/sh
# Build the Minecraft ports' web client from its pinned sources with Orthros' patches (docs/browser-ports.md,
# "Minecraft ports") into a release data/engines/<id>/ — the way its authors build their self-host release (Node 22,
# pnpm install, pnpm build), in a Docker container capped in memory, under the project's one-compile-at-a-time lock.
#   sources:  data/engines/src/minecraft-web-client-<tag>.tar.gz (lock.json "sources", checked by its SHA-256)
#   patches:  tools/minecraft/src-patches/*.patch, applied in name order with git apply (each must apply cleanly); a
#             patch of a dependency is a file patches/<name>[@<version>].patch they add (pnpm's format, dev.sh dep-patch):
#             package.json's patchedDependencies and the lockfile's hashes are derived from those files in the build
#             (dep-patches.mjs: nothing else in the lockfile may move), the install stays --frozen-lockfile
#   pinned:   the sound map generated/sounds.js, built in the container (sounds.mjs map) from the upstream one
#             (lock.json soundsMap: the self-host release's dist/sounds.js, from an installed release) and the sound pack
#             (lock.json sounds: Mojang's sounds.json of the client's newest version, its files on this site); the game's
#             entity models in generated/vanillaModels.json, read from its client jar on this machine (Java 25; lock.json
#             entityModels, lib.sh mc_entity_models); with a renderer patch, its worker bundles rebuilt from the patched
#             sources (renderer-workers.mjs, lock.json renderer); the client's minecraft-data with the newer versions
#             (lock.json minecraftData, made by minecraft-data.mjs, in vendor/: lib.sh mc_minecraft_data; kept by the
#             install in data/engines/src/, where the next builds take it)
#   work:     /tmp/orthros-scratch/mcbuild/work (or --work <dir>) — the patched tree and its node_modules, kept between
#             builds (a fresh tree each build, node_modules, the pnpm store and the tools' caches reused); the network is
#             used by pnpm install and the client's own build steps (the game's jar for its worldgen data). It is erased
#             at each build: --work takes only a folder under /tmp/orthros-scratch/ (not a dev.sh one) that is absent,
#             empty or an earlier build tree.
# The built dist/ is installed by install-engine.mjs (brotli copies, release.json with the patches' digests; the client's
# and the renderer's source archives given from here, no download; the game's languages with the servers' ViaBackwards
# jar and lang.mjs's cache, ORTHROS_MC_VIABACKWARDS_JAR for another jar; the game's client jar the build cached for its
# worldgen data — Mojang's text fonts are taken from it, each checked by its SHA-256 —, without which install-engine.mjs
# downloads the lock's). An installed release is never overwritten: a new id for every change (players' browsers keep a
# release's files for good).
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
# (the work folder is erased below: only a scratch folder that is new, empty or an earlier build tree — never a slip
# such as --work . or a data/ folder)
work=$(realpath -m "$work")
case $work/ in
  /tmp/orthros-scratch/mcdev/*) echo "--work $work: a dev.sh folder (dev.sh build builds those)" >&2; exit 2 ;;
  /tmp/orthros-scratch/?*/) ;;
  *) echo "--work $work: not under /tmp/orthros-scratch/ (the folder is erased at each build)" >&2; exit 2 ;;
esac
if [ -d "$work" ] && [ -n "$(ls -A "$work")" ]; then
  [ "$(git -C "$work" rev-parse --show-toplevel 2>/dev/null)" = "$work" ] &&
    git -C "$work" log --format=%s --max-parents=0 HEAD 2>/dev/null | grep -q '^minecraft-web-client ' ||
    { echo "--work $work: a folder with other files than an earlier build tree (it would be erased)" >&2; exit 2; }
elif [ -e "$work" ] && [ ! -d "$work" ]; then echo "--work $work: not a folder" >&2; exit 2; fi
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
mc_entity_models "$work"
mc_biome_colormaps "$work"
mc_block_textures "$work"
mc_minecraft_data "$work"
# ---- install and build, as its own release workflow does (.github/workflows/build-zip.yml), capped in memory
mc_container "$work" deps install sounds build workers
mc_check_dist "$work/dist"
# (the dependency patches' declarations, derived in the build, are part of the tree dev.sh clones)
git_ add -A
git_ diff --cached --quiet || git_ commit -q -m "Dependency patches declared (tools/minecraft/dep-patches.mjs)"
echo "built: $work/dist"
[ -n "$install" ] || exit 0
renderer_tgz=$(mc_renderer_archive "$data/engines" "$engines")
set -- --sources "$tarball" --renderer-sources "$renderer_tgz" --minecraft-data "$work/vendor/$(mc_lock minecraftData.output.file)" --lang-cache "$base/cache/lang"
# (the game's languages: the servers' own ViaBackwards jar when it is the lock's — no download —, else lang.mjs takes
# the lock's release from its cache or GitHub; Mojang's files from the same cache, by their digests)
vbjar=${ORTHROS_MC_VIABACKWARDS_JAR:-/srv/minecraft_servers/server_pc/plugins/ViaBackwards-$(mc_lock languages.viaBackwards.version).jar}
if [ -f "$vbjar" ] && [ "$(mc_sha "$vbjar")" = "$(mc_lock languages.viaBackwards.sha256)" ]; then set -- "$@" --viabackwards-jar "$vbjar"; fi
# (the client jar the build's worldgen step cached: mc_container's /root/.cache)
if [ -f "$base/cache/mc-worldgen/client.jar" ]; then set -- "$@" --client-jar "$base/cache/mc-worldgen/client.jar"; fi
node "$root/tools/minecraft/install-engine.mjs" --dist "$work/dist" --id "$id" --engines-dir "$engines" --patches-dir "$root/tools/minecraft/src-patches" "$@"
