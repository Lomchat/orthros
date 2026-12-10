#!/bin/sh
# Development loop on the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"), for one change at a
# time: a tree of its own (a clone of the patched build tree of tools/minecraft/build.sh, its node_modules hard-linked),
# built in the same capped container under the project's one-compile-at-a-time lock, and served by a scratch Orthros
# server (this checkout's code) with a scratch games folder — the Minecraft version only, its servers the live ones — and
# a scratch engines folder holding that build. Everything under /tmp/orthros-scratch/mcdev/<name>/.
#   sh tools/minecraft/dev.sh new <name>          the tree at mcdev/<name>/tree (a git repository: commit there, diff there)
#   sh tools/minecraft/dev.sh build <name>        pnpm build in it (~2 min; waits for the build lock)
#   sh tools/minecraft/dev.sh serve <name> <port> its dist as the release minecraft-web-client-dev, on 127.0.0.1:<port>
#                                                 (http://127.0.0.1:<port>/ports/minecraft/minecraft-survie/)
#   sh tools/minecraft/dev.sh stop <name>         the scratch server stopped (its PID file)
#   sh tools/minecraft/dev.sh patch <name>        the tree's changes since its baseline (the pinned sources with Orthros'
#                                                 src-patches), as a patch for tools/minecraft/src-patches/, on stdout
#   sh tools/minecraft/dev.sh rm <name>           all of it removed
# Browser checks go through tools/with-browser-slot.sh; the client page is reached locally (no X-Forwarded-For: the
# libraries' access rules let a local request in).
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
cmd=${1:?usage: dev.sh new|build|serve|stop|patch|rm <name> [port]}; name=${2:?a name}
case $name in *[!a-z0-9-]*|'') echo "a name is [a-z0-9-]" >&2; exit 2 ;; esac
base=/tmp/orthros-scratch/mcbuild dir=/tmp/orthros-scratch/mcdev/$name
# (a git worktree has no data/: the live one's, read only)
data=$root/data; [ -d "$data/games/minecraft" ] || data=/srv/orthros/data
tree=$dir/tree
case $cmd in
  new)
    [ -d "$base/work/node_modules" ] || { echo "no build tree: sh tools/minecraft/build.sh <id> --no-install first" >&2; exit 1; }
    [ ! -e "$dir" ] || { echo "$dir exists" >&2; exit 1; }
    mkdir -p "$dir"
    git clone -q "$base/work" "$tree"
    git -C "$tree" rev-parse HEAD > "$dir/baseline"
    cp -al "$base/work/node_modules" "$tree/node_modules"
    echo "$tree (baseline $(git -C "$tree" rev-parse --short HEAD): the pinned sources with Orthros' patches)" ;;
  build)
    [ -d "$tree" ] || { echo "no tree $tree" >&2; exit 1; }
    exec 8>/tmp/orthros-heavy-build.lock; flock 8
    "$root/tools/mem-check.sh" -w "${ORTHROS_BUILD_MEM_MIN_GB:-20}"
    docker run --rm --memory "${ORTHROS_BUILD_MEM:-12g}" --cpus "${ORTHROS_BUILD_CPUS:-8}" \
      -v "$tree:/app" -v "$base/pnpm-store:/pnpm-store" -w /app -e CI=true -e LOCAL_CONFIG_FILE=config.mcraft-only.json \
      -e DISABLE_SERVICE_WORKER=true node:22-alpine sh -c '
        set -e
        corepack enable && corepack prepare "$(node -p "require(\"./package.json\").packageManager")" --activate >/dev/null
        pnpm build 2>&1 | tail -40'
    [ -f "$tree/dist/index.html" ] && echo "built: $tree/dist" ;;
  serve)
    port=${3:?a port}
    [ -f "$tree/dist/index.html" ] || { echo "not built: dev.sh build $name" >&2; exit 1; }
    "$0" stop "$name" >/dev/null 2>&1 || true
    rel=$dir/engines/minecraft-web-client-dev
    command rm -rf "$dir/engines" "$dir/games"; mkdir -p "$rel" "$dir/games/minecraft/base" "$dir/games/minecraft/versions/survie-26.3"
    cp -al "$tree/dist" "$rel/app"
    printf '{"id":"minecraft-web-client-dev","builtFromSources":true,"tree":"%s"}\n' "$tree" > "$rel/release.json"
    command cp -f "$data/games/minecraft/cover.jpg" "$dir/games/minecraft/"
    python3 - "$data/games/minecraft/manifest.json" "$dir/games/minecraft/manifest.json" <<'PY'
import json, sys
m = json.load(open(sys.argv[1], encoding='utf-8'))
m['versions'][0]['minecraft']['engine'] = 'minecraft-web-client-dev'
open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps(m, indent=2, ensure_ascii=False))
PY
    cd "$root"
    nohup node src/server/server.js --port "$port" --games-dir "$dir/games" --engines-dir "$dir/engines" > "$dir/server.log" 2>&1 &
    echo $! > "$dir/server.pid"
    sleep 2
    curl -sf -o /dev/null "http://127.0.0.1:$port/api/manifests" && echo "serving http://127.0.0.1:$port/ports/minecraft/minecraft-survie/ (pid $(cat "$dir/server.pid"))" ;;
  stop)
    [ -f "$dir/server.pid" ] || exit 0
    pid=$(cat "$dir/server.pid")
    # (only our own server: its command line names this folder)
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q -- "--games-dir $dir/games"; then kill "$pid"; fi
    command rm -f "$dir/server.pid" ;;
  patch)
    git -C "$tree" add -A >/dev/null 2>&1
    git -C "$tree" diff --cached "$(cat "$dir/baseline")" -- . ':!node_modules' ':!dist' ;;
  rm)
    "$0" stop "$name" || true
    command rm -rf "$dir" ;;
  *) echo "unknown command $cmd" >&2; exit 2 ;;
esac
