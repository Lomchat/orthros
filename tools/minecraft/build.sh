#!/bin/sh
# Build the Minecraft ports' web client from its pinned sources with Orthros' patches (docs/browser-ports.md,
# "Minecraft ports") into a release data/engines/<id>/ — the way its authors build their self-host release (Node 22,
# pnpm install, pnpm build), in a Docker container capped in memory, under the project's one-compile-at-a-time lock.
#   sources: data/engines/src/minecraft-web-client-<tag>.tar.gz (lock.json "sources", checked by its SHA-256)
#   patches: tools/minecraft/src-patches/*.patch, applied in name order with git apply (each must apply cleanly)
#   work:    /tmp/orthros-scratch/mcbuild/work — the patched tree and its node_modules, kept between builds (a fresh
#            tree each build, node_modules and the pnpm store reused); the network is used by pnpm install only
# The built dist/ is installed by install-engine.mjs (brotli copies, release.json with the patches' digests). An installed
# release is never overwritten: a new id for every change (players' browsers keep a release's files for good).
# Usage: sh tools/minecraft/build.sh <release id> [--engines-dir <dir>] [--no-install]
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
id=${1:?usage: build.sh <release id> [--engines-dir <dir>] [--no-install]}; shift
# (a git worktree has no data/: the live one's)
data=$root/data; [ -d "$data/engines" ] || data=/srv/orthros/data
engines=$data/engines install=1
while [ $# -gt 0 ]; do
  case $1 in
    --engines-dir) engines=$2; shift 2 ;;
    --no-install) install=; shift ;;
    *) echo "unknown argument $1" >&2; exit 2 ;;
  esac
done
case $id in minecraft-web-client-*) ;; *) echo "a release id starts with minecraft-web-client-" >&2; exit 2 ;; esac
[ -z "$install" ] || [ ! -e "$engines/$id" ] || { echo "$engines/$id: installed already (a new id for a new build)" >&2; exit 1; }
# (one compile at a time for the whole project, and only with memory to spare: CLAUDE.md "Memory budget")
exec 8>/tmp/orthros-heavy-build.lock; flock 8
"$root/tools/mem-check.sh" -w "${ORTHROS_BUILD_MEM_MIN_GB:-20}"
"$root/tools/disk-check.sh"
lock=$root/tools/minecraft/lock.json
field() { python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['client'][sys.argv[2]])" "$lock" "$1"; }
tag=$(field tag); commit=$(field commit)
tarball=$engines/src/minecraft-web-client-${tag#v}.tar.gz
want=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['client']['sources']['sha256'])" "$lock")
[ -f "$tarball" ] || { echo "$tarball missing: node tools/minecraft/install-engine.mjs fetches it" >&2; exit 1; }
[ "$(sha256sum "$tarball" | cut -d' ' -f1)" = "$want" ] || echo "warning: $tarball differs from the lock's SHA-256 (GitHub's generated archive): building it all the same" >&2
base=/tmp/orthros-scratch/mcbuild work=/tmp/orthros-scratch/mcbuild/work
mkdir -p "$base/pnpm-store"
# ---- a fresh tree: the pinned sources (a git repository at that state), then each patch — node_modules kept
if [ -d "$work/node_modules" ]; then command mv -f "$work/node_modules" "$base/node_modules.keep"; fi
command rm -rf "$work"; mkdir -p "$work"
tar -xzf "$tarball" -C "$work" --strip-components=1
git -C "$work" init -q && git -C "$work" add -A && git -C "$work" -c user.name=orthros -c user.email=orthros@localhost commit -q -m "minecraft-web-client $tag ($commit)"
for p in "$root"/tools/minecraft/src-patches/*.patch; do
  [ -e "$p" ] || continue
  git -C "$work" apply --index "$p" || { echo "patch $(basename "$p") does not apply" >&2; exit 1; }
  echo "applied $(basename "$p")"
done
# (the patched tree committed: tools/minecraft/dev.sh clones it — a change made there is a patch on top of these)
git -C "$work" -c user.name=orthros -c user.email=orthros@localhost commit -q --allow-empty -m "Orthros' patches (tools/minecraft/src-patches)" 
if [ -d "$base/node_modules.keep" ]; then command mv -f "$base/node_modules.keep" "$work/node_modules"; fi
# ---- install and build, as its own release workflow does (.github/workflows/build-zip.yml), capped in memory
docker run --rm --memory "${ORTHROS_BUILD_MEM:-12g}" --cpus "${ORTHROS_BUILD_CPUS:-8}" \
  -v "$work:/app" -v "$base/pnpm-store:/pnpm-store" -w /app -e CI=true -e LOCAL_CONFIG_FILE=config.mcraft-only.json \
  -e DISABLE_SERVICE_WORKER=true node:22-alpine sh -c '
    set -e
    apk add --no-cache git >/dev/null
    corepack enable && corepack prepare "$(node -p "require(\"./package.json\").packageManager")" --activate >/dev/null
    pnpm config set store-dir /pnpm-store >/dev/null
    pnpm install --frozen-lockfile
    pnpm build'
[ -f "$work/dist/index.html" ] || { echo "the build made no dist/index.html" >&2; exit 1; }
echo "built: $work/dist"
[ -n "$install" ] || exit 0
node "$root/tools/minecraft/install-engine.mjs" --dist "$work/dist" --id "$id" --engines-dir "$engines" --patches-dir "$root/tools/minecraft/src-patches"
