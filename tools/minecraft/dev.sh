#!/bin/sh
# Development loop on the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"), for one change at a
# time: a tree of its own (a clone of the patched build tree of tools/minecraft/build.sh, its node_modules hard-linked),
# built in the same capped container under the project's one-compile-at-a-time lock, and served by a scratch Orthros
# server (this checkout's code) with a scratch games folder — the Minecraft version only, its servers the live ones — and
# a scratch engines folder holding that build. Everything under /tmp/orthros-scratch/mcdev/<name>/.
#   sh tools/minecraft/dev.sh new <name>          the tree at mcdev/<name>/tree (a git repository: commit there, diff there)
#   sh tools/minecraft/dev.sh build <name>        its dependency patches declared and installed, the game's entity models
#                                                 made (lib.sh mc_entity_models), the client's minecraft-data put in
#                                                 vendor/ (lib.sh mc_minecraft_data), pnpm build, the renderer's
#                                                 workers rebuilt if it is patched (or ORTHROS_MC_RENDERER_WORKERS=rebuild),
#                                                 the output checked (~1 min; waits for the build lock)
#   sh tools/minecraft/dev.sh serve <name> <port> its dist as the release minecraft-web-client-dev, on 127.0.0.1:<port>
#                                                 (http://127.0.0.1:<port>/ports/minecraft/minecraft-survie/), with the
#                                                 sound pack (lock.json sounds) of data/engines/ or $ORTHROS_MC_SOUNDS_ENGINES,
#                                                 the game's languages, vanilla assets (lock.json vanillaAssets),
#                                                 title-screen panorama (lock.json panorama), font (lock.json
#                                                 fonts: fonts.mjs) and built-in resource packs (lock.json
#                                                 builtInPacks: builtin-packs.mjs) when the builds' caches have
#                                                 them or Mojang can be reached (else the live release's vanilla-assets/),
#                                                 brotli copies as an install makes them (brotli-copies.mjs);
#                                                 $ORTHROS_MC_CLIENT_VERSIONS (26.3,26.1: the versions offered),
#                                                 $ORTHROS_MC_SERVER_PORT (a scratch server in place of the first one) and
#                                                 $ORTHROS_MC_SERVER_PACKS (its resource packs: a JSON list of { url, sha1 },
#                                                 kept in mcdev/<name>/minecraft-packs — a <sha1>.zip put there is not fetched)
#   sh tools/minecraft/dev.sh stop <name>         the scratch server stopped (its PID file)
#   sh tools/minecraft/dev.sh patch <name>        the tree's changes since its baseline (the pinned sources with Orthros'
#                                                 src-patches), as a patch for tools/minecraft/src-patches/, on stdout
#   sh tools/minecraft/dev.sh dep-patch <name> <package>[@<version>] [commit|drop]
#                                                 a change to a dependency (below)
#   sh tools/minecraft/dev.sh rm <name>           all of it removed
#
# Dependencies (mineflayer, mineflayer-mouse, minecraft-renderer, minecraft-inventory, prismarine-item,
# prismarine-windows, @nxg-org/mineflayer-physics-util, flying-squid (@zardoy/flying-squid), browserfs…):
#   NEVER edit a file under node_modules: every file there is a hard link into the pnpm store shared by all trees and
#   builds — an edit changes it for all of them, silently. A dependency is changed with pnpm's own patches:
#   1. dev.sh dep-patch <name> <package>             an editable copy of the package as the tree has it in
#                                                    mcdev/<name>/tree/.orthros-deps/<package>/ (a scope without its @,
#                                                    its slash a +: zardoy+flying-squid@0.0.141) — plain files, edit them
#                                                    there: the published package (pnpm patch --ignore-existing) with the
#                                                    tree's patch of it applied (dep-patches.mjs open; pnpm itself skips
#                                                    it for a package installed from git: mineflayer, minecraft-protocol,
#                                                    prismarine-*, @nxg-org/mineflayer-physics-util). The package's own
#                                                    name, not an alias (@zardoy/flying-squid, not flying-squid);
#                                                    <name>@<version> when several versions are installed (it says which:
#                                                    @zardoy/flying-squid@0.0.141 is the client's single player).
#   2. dev.sh dep-patch <name> <package> commit      pnpm patch-commit: the whole difference from the published package
#                                                    (the old patch and the new change) in the package's patch file — the
#                                                    one it had, whatever name pnpm gives (minecraft-protocol's stays
#                                                    patches/minecraft-protocol@1.68.0.patch), else
#                                                    patches/<name>[@<version>].patch —; declared and the lockfile written
#                                                    again as a build does (dep-patches.mjs sync: nothing but patch hashes
#                                                    may differ from the tree's baseline lockfile), installed in the tree's
#                                                    node_modules (pnpm relinks it: the store is not touched); the editable
#                                                    copy removed. On a failure all of it is put back, the copy kept.
#                                                    dev.sh build next.
#      dev.sh dep-patch <name> <package> drop        the editable copy abandoned.
#   3. dev.sh patch <name> carries that file (a new file of patches/, or a change of one the client's authors have:
#      minecraft-protocol, pixelarticons, mineflayer-item-map-downloader). It leaves out package.json and
#      pnpm-lock.yaml: the build derives their patch entries and hashes from the files of patches/ (dep-patches.mjs), so
#      two patches of different dependencies never conflict. Two changes of the same dependency are one file: reopening
#      it (step 1) starts from the change already made; two src-patches each patching it must be merged into one file
#      (two files that could patch one package — minecraft-renderer.patch beside minecraft-renderer@0.1.157.patch —
#      stop the build). A dependency patch is removed by deleting its file (then dev.sh build).
#   A patch of minecraft-renderer also rebuilds its worker bundles (mesher.js, mesherWasm.js, lightOwnerWorker.js,
#   threeWorker.js) from the patched sources in the build (renderer-workers.mjs): its main-thread code is bundled from
#   its src/ anyway. Its WebAssembly mesher (Rust) is not rebuilt.
# Browser checks go through tools/with-browser-slot.sh; the client page is reached locally (no X-Forwarded-For: the
# libraries' access rules let a local request in).
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
cmd=${1:?usage: dev.sh new|build|serve|stop|patch|dep-patch|rm <name> [port | package [commit|drop]]}; name=${2:?a name}
case $name in *[!a-z0-9-]*|'') echo "a name is [a-z0-9-]" >&2; exit 2 ;; esac
base=/tmp/orthros-scratch/mcbuild dir=/tmp/orthros-scratch/mcdev/$name
# (a git worktree has no data/: the live one's, read only)
data=$root/data; [ -d "$data/games/minecraft" ] || data=/srv/orthros/data
tree=$dir/tree
. "$root/tools/minecraft/lib.sh"
# The digest of a tree's scripts/makeOptimizedMcData.mjs, which makes the version data in generated/
mc_data_script_sum() { sha256sum "$1/scripts/makeOptimizedMcData.mjs" | cut -c1-64; }
# The tree's baseline lockfile, which its dependency patches' lockfile is checked against (dep-patches.mjs sync): only
# patch hashes may differ from it, as in build.sh, where the pinned lockfile is the reference.
baseline_lock() {
  mkdir -p "$tree/.orthros-deps"
  # (never part of the tree's changes, nor dev.sh patch's)
  grep -qx '/.orthros-deps/' "$tree/.git/info/exclude" 2>/dev/null || printf '/.orthros-deps/\n' >> "$tree/.git/info/exclude"
  git -C "$tree" show "$(cat "$dir/baseline"):pnpm-lock.yaml" > "$tree/.orthros-deps/.baseline-pnpm-lock.yaml"
  ORTHROS_DEP_LOCK_BASE=/app/.orthros-deps/.baseline-pnpm-lock.yaml; export ORTHROS_DEP_LOCK_BASE
}
case $cmd in
  new)
    [ -d "$base/work/node_modules" ] || { echo "no build tree: sh tools/minecraft/build.sh <id> --no-install first" >&2; exit 1; }
    [ ! -e "$dir" ] || { echo "$dir exists" >&2; exit 1; }
    mkdir -p "$dir"
    git clone -q "$base/work" "$tree"
    git -C "$tree" rev-parse HEAD > "$dir/baseline"
    printf '/.orthros-deps/\n' >> "$tree/.git/info/exclude"
    cp -al "$base/work/node_modules" "$tree/node_modules"
    mc_unshare_pnpm_meta "$tree"
    # (the build tree's generated data, copied: the client's build then only remakes what its sources change)
    if [ -d "$base/work/generated" ]; then
      cp -a "$base/work/generated" "$tree/generated"
      command rm -rf "$tree/generated/renderer-build" "$tree/generated/renderer-scripts"
      # (its version data made by the build tree's scripts/makeOptimizedMcData.mjs: that script's digest, which build compares)
      mc_data_script_sum "$base/work" > "$tree/generated/.orthros-mcdata-script"
    fi
    echo "$tree (baseline $(git -C "$tree" rev-parse --short HEAD): the pinned sources with Orthros' patches)" ;;
  build)
    [ -d "$tree" ] || { echo "no tree $tree" >&2; exit 1; }
    exec 8>/tmp/orthros-heavy-build.lock; flock 8
    "$root/tools/mem-check.sh" -w "${ORTHROS_BUILD_MEM_MIN_GB:-20}"
    mc_unshare_pnpm_meta "$tree"
    mc_sounds_map "$tree" "$data/engines"
    mc_renderer_scripts "$tree" "$data/engines"
    mc_entity_models "$tree"
    mc_biome_colormaps "$tree"
    mc_block_textures "$tree"
    mc_minecraft_data "$tree"
    baseline_lock
    # (the version data the client's build keeps in generated/ is made again only when missing or for another
    # minecraft-data (rsbuild.config.ts): made by another scripts/makeOptimizedMcData.mjs than the tree's — the build
    # tree's, before a src-patch changed it (its attribute ids: a player 0.18 high on a 26.1 server) —, it is dropped)
    script=$(mc_data_script_sum "$tree")
    if [ "$(cat "$tree/generated/.orthros-mcdata-script" 2>/dev/null)" != "$script" ]; then
      echo "dev.sh: the version data in generated/ made again (scripts/makeOptimizedMcData.mjs differs)"
      command rm -f "$tree/generated/minecraft-data-optimized.json" "$tree/generated/mc-data-compressed.js" "$tree/generated/data-variant.txt"
    fi
    if ! mc_container "$tree" deps install sounds build workers > "$dir/build.log" 2>&1; then
      tail -60 "$dir/build.log" >&2; echo "the build failed: $dir/build.log" >&2; exit 1
    fi
    printf '%s\n' "$script" > "$tree/generated/.orthros-mcdata-script"
    grep -E '^(dependency patch|renderer workers)' "$dir/build.log" || true
    mc_check_dist "$tree/dist"
    echo "built: $tree/dist ($dir/build.log)" ;;
  serve)
    port=${3:?a port}
    [ -f "$tree/dist/index.html" ] || { echo "not built: dev.sh build $name" >&2; exit 1; }
    sh "$0" stop "$name" >/dev/null 2>&1 || true
    rel=$dir/engines/minecraft-web-client-dev
    command rm -rf "$dir/engines" "$dir/games"; mkdir -p "$rel" "$dir/games/minecraft/base" "$dir/games/minecraft/versions/survie-26.3"
    cp -al "$tree/dist" "$rel/app"
    # (the game's texts in other languages, as an install puts them in a release — lang.mjs writes new files, never
    # through the dist's hard links —; downloads kept in the builds' cache by their digests. Optional: without them —
    # no network and an empty cache — the client stays in English, the server starts all the same)
    node "$root/tools/minecraft/lang.mjs" --app "$rel/app" --cache "$base/cache/lang" > /dev/null ||
      echo "dev.sh: no game languages in this dev release (lang.mjs failed): the client stays in English" >&2
    # (Mojang's files the client reads from the release, lock.json vanillaAssets — fonts of text components, the win
    # screen's texts —, from the client jar the builds cached, as an install puts them; optional the same way. Without
    # that jar, the live release's vanilla-assets/ — each file checked by its SHA-256 at its install —, else none: the
    # enchanting table's words and illager text drawn in the default font, no End Poem)
    if ! node "$root/tools/minecraft/vanilla-assets.mjs" --jar "$base/cache/mc-worldgen/client.jar" --app "$rel/app" > /dev/null; then
      live=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["versions"][0]["minecraft"]["engine"])' "$data/games/minecraft/manifest.json")
      if [ -d "$data/engines/$live/app/vanilla-assets" ]; then cp -r "$data/engines/$live/app/vanilla-assets" "$rel/app/"
      else echo "dev.sh: no vanilla assets in this dev release (no cached client jar, none in $live): no bitmap fonts, no End Poem" >&2; fi
    fi
    # (the game's title-screen panorama, lock.json panorama — its faces from the builds' cache or Mojang, as WebP, as an
    # install puts them —; optional the same way: without it the client draws its own older one)
    node "$root/tools/minecraft/panorama.mjs" --app "$rel/app" --cache "$base/cache/lang" > /dev/null ||
      echo "dev.sh: no game panorama in this dev release (panorama.mjs failed): the client's own older one" >&2
    # (the game's font, lock.json fonts — the sheets from the cached client jar, Unifont from the builds' cache or Mojang,
    # made into TrueType as an install makes it —; optional the same way: without it the client draws with Mojangles)
    node "$root/tools/minecraft/fonts.mjs" --jar "$base/cache/mc-worldgen/client.jar" --app "$rel/app" --cache "$base/cache/lang" > /dev/null ||
      echo "dev.sh: no game font in this dev release (fonts.mjs failed): the client draws with Mojangles" >&2
    # (the game's built-in resource packs, lock.json builtInPacks — from the builds' cache or Mojang, as an install puts
    # them —; optional the same way: without them the packs screen lists none)
    node "$root/tools/minecraft/builtin-packs.mjs" --app "$rel/app" --cache "$base/cache/lang" > /dev/null ||
      echo "dev.sh: no built-in resource packs in this dev release (builtin-packs.mjs failed)" >&2
    # (brotli copies, as an install makes them — after every file of the release is in place —: a measurement on a slow
    # link sees the bytes players get — those of a build before kept by their digests, so a rebuild compresses only what
    # changed)
    node "$root/tools/minecraft/brotli-copies.mjs" "$rel/app" --cache "$dir/brotli-cache"
    printf '{"id":"minecraft-web-client-dev","builtFromSources":true,"tree":"%s"}\n' "$tree" > "$rel/release.json"
    # (the sound pack its map plays, linked from where it is installed: the live engines folder, else
    # $ORTHROS_MC_SOUNDS_ENGINES — a scratch one, sounds.mjs install --engines-dir)
    pack=$(mc_lock sounds.id)
    for d in "$data/engines" ${ORTHROS_MC_SOUNDS_ENGINES:+"$ORTHROS_MC_SOUNDS_ENGINES"}; do
      if [ -f "$d/$pack/release.json" ]; then ln -s "$(cd "$d/$pack" && pwd)" "$dir/engines/$pack"; break; fi
    done
    [ -e "$dir/engines/$pack" ] || echo "the sound pack $pack is not installed: no game sounds (node tools/minecraft/sounds.mjs install --engines-dir <dir>, then ORTHROS_MC_SOUNDS_ENGINES=<dir>)" >&2
    command cp -f "$data/games/minecraft/cover.jpg" "$dir/games/minecraft/"
    # (ORTHROS_MC_CLIENT_VERSIONS=26.3,26.1 — the versions the page offers, the first by default —, ORTHROS_MC_SERVER_PORT —
    # the servers' first one on a scratch server of that port, told no player's address: a vanilla server reads no PROXY
    # header —: a check of a client version or of a server of its own)
    python3 - "$data/games/minecraft/manifest.json" "$dir/games/minecraft/manifest.json" <<'PY'
import json, os, sys
m = json.load(open(sys.argv[1], encoding='utf-8'))
mc = m['versions'][0]['minecraft']
mc['engine'] = 'minecraft-web-client-dev'
if os.environ.get('ORTHROS_MC_CLIENT_VERSIONS'): mc['clientVersions'] = os.environ['ORTHROS_MC_CLIENT_VERSIONS'].split(',')
if os.environ.get('ORTHROS_MC_SERVER_PORT'):
    mc['servers'][0]['port'] = int(os.environ['ORTHROS_MC_SERVER_PORT'])
    mc['servers'][0].pop('proxyProtocol', None)
if os.environ.get('ORTHROS_MC_SERVER_PACKS'): mc['servers'][0]['resourcePacks'] = json.loads(os.environ['ORTHROS_MC_SERVER_PACKS'])
open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps(m, indent=2, ensure_ascii=False))
PY
    cd "$root"
    nohup node src/server/server.js --port "$port" --games-dir "$dir/games" --engines-dir "$dir/engines" --minecraft-packs "$dir/minecraft-packs" > "$dir/server.log" 2>&1 &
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
    # (package.json and pnpm-lock.yaml: their dependency patch entries are derived by the build — any other change of
    # them is not carried, said here)
    python3 - "$tree" "$(cat "$dir/baseline")" <<'PY' >&2
import json, subprocess, sys
tree, baseline = sys.argv[1], sys.argv[2]
def manifest(text):
    m = json.loads(text); m.get('pnpm', {}).pop('patchedDependencies', None); return m
old = subprocess.run(['git', '-C', tree, 'show', f'{baseline}:package.json'], capture_output=True, text=True, check=True).stdout
if manifest(old) != manifest(open(f'{tree}/package.json').read()):
    print('dev.sh patch: package.json differs from the baseline beyond its dependency patches: not carried by the patch')
PY
    git -C "$tree" diff --cached "$(cat "$dir/baseline")" -- . ':!node_modules' ':!dist' ':!package.json' ':!pnpm-lock.yaml' ;;
  dep-patch)
    pkg=${3:?usage: dev.sh dep-patch <name> <package>[@<version>] [commit|drop]}; action=${4:-open}
    [ -d "$tree" ] || { echo "no tree $tree" >&2; exit 1; }
    # (the copy's folder: the package's name without its scope's @ and slash)
    edit=$(printf '%s' "$pkg" | sed 's|^@||; s|/|+|g')
    case $edit in *[!A-Za-z0-9.@+_-]*) echo "not a package name: $pkg" >&2; exit 2 ;; esac
    grep -qx '/.orthros-deps/' "$tree/.git/info/exclude" 2>/dev/null || printf '/.orthros-deps/\n' >> "$tree/.git/info/exclude"
    mc_unshare_pnpm_meta "$tree"
    # (the copy, and its state beside it: the package, the tree's patch applied to it)
    copy=$tree/.orthros-deps/$edit state=$tree/.orthros-deps/$edit.orthros.json
    case $action in
      open)
        [ ! -e "$copy" ] || { echo "$copy is open already (commit or drop it)" >&2; exit 1; }
        if ! ORTHROS_DEP=$pkg ORTHROS_DEP_DIR=$edit mc_container "$tree" dep-open > "$dir/dep-patch.log" 2>&1 || [ ! -d "$copy" ] || [ ! -f "$state" ]; then
          # (pnpm asks which version when several are installed: no terminal here)
          if grep -q 'Choose which version' "$dir/dep-patch.log"; then
            echo "several versions of $pkg are installed: dev.sh dep-patch $name $pkg@<version>, one of" \
              $(sed 's/\x1b\[[0-9;?]*[A-Za-z]//g' "$dir/dep-patch.log" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[-+.0-9A-Za-z]*' | sort -u) >&2
          else tail -20 "$dir/dep-patch.log" >&2; fi
          command rm -rf "$copy" "$state"
          echo "no editable copy of $pkg made ($dir/dep-patch.log)" >&2; exit 1
        fi
        grep -E '^dependency patch' "$dir/dep-patch.log" || true
        echo "edit $copy, then: sh tools/minecraft/dev.sh dep-patch $name $pkg commit" ;;
      commit)
        [ -d "$copy" ] && [ -f "$state" ] || { echo "no editable copy of $pkg: dev.sh dep-patch $name $pkg first" >&2; exit 1; }
        # (an install: under the build lock)
        exec 8>/tmp/orthros-heavy-build.lock; flock 8
        baseline_lock
        # (the install reads the client's minecraft-data from vendor/, which only a build put there before)
        mc_minecraft_data "$tree" > /dev/null
        if ! ORTHROS_DEP_DIR=$edit mc_container "$tree" dep-commit install > "$dir/dep-patch.log" 2>&1; then
          tail -40 "$dir/dep-patch.log" >&2; echo "dep-patch failed: $dir/dep-patch.log (the copy is kept)" >&2; exit 1
        fi
        command rm -rf "$copy" "$state"
        grep -E '^dependency patch' "$dir/dep-patch.log" || true
        git -C "$tree" status --short -- patches ;;
      drop) command rm -rf "$copy" "$state" ;;
      *) echo "dep-patch: open, commit or drop" >&2; exit 2 ;;
    esac ;;
  rm)
    sh "$0" stop "$name" || true
    command rm -rf "$dir" ;;
  *) echo "unknown command $cmd" >&2; exit 2 ;;
esac
