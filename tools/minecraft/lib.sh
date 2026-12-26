# Shared by tools/minecraft/build.sh and dev.sh (sourced; $root is the checkout, $base the builds' folder): what a build
# of the web client takes besides its sources, its container, the checks of its output. (sh has no local variables:
# every one set here starts with _mc_, so that none overwrites the caller's.)
lock=$root/tools/minecraft/lock.json

# A value of lock.json's `client`, by its path: mc_lock soundsMap.sha256
mc_lock() {
  python3 -c 'import json, sys
v = json.load(open(sys.argv[1]))["client"]
for k in sys.argv[2].split("."): v = v[k]
print(v)' "$lock" "$1"
}
mc_sha() { sha256sum "$1" | cut -d' ' -f1; }

# What the build's sound map is made from (tools/minecraft/sounds.mjs map, the container's `sounds` step, writes
# <tree>/generated/sounds.js, which the build copies to dist/ — rsbuild.config.ts): the pinned upstream map in
# generated/sounds-upstream.js — the self-host release's dist/sounds.js (lock.json soundsMap), from an installed release:
# upstream's build has none of its own (its CI downloads one from a branch that moves) — and the sound pack's part
# (lock.json sounds) in generated/sound-pack/ (sounds.mjs meta: from the installed pack, else from Mojang's metadata).
mc_sounds_map() { # <tree> <engines dir>...
  _mc_t=$1; shift; _mc_want=$(mc_lock soundsMap.sha256)
  mkdir -p "$_mc_t/generated"; command rm -f "$_mc_t/generated/sounds.js"
  for _mc_d; do
    for _mc_f in "$_mc_d"/minecraft-web-client-*/app/sounds.js; do
      [ -f "$_mc_f" ] && [ "$(mc_sha "$_mc_f")" = "$_mc_want" ] || continue
      command cp -f --remove-destination "$_mc_f" "$_mc_t/generated/sounds-upstream.js"
      node "$root/tools/minecraft/sounds.mjs" meta "$_mc_t/generated/sound-pack" "$@" --cache "$base/cache/sounds"
      return
    done
  done
  echo "the pinned sound map (lock.json soundsMap) is in no installed release: node tools/minecraft/install-engine.mjs installs the upstream one" >&2
  return 1
}

# The renderer's pinned sources (lock.json renderer), on stdout: data/engines/src/ (install-engine.mjs keeps them there)
# or another engines folder's, else fetched once into the builds' folder.
mc_renderer_archive() { # <engines dir>...
  _mc_v=$(mc_lock renderer.version)
  for _mc_d; do
    if [ -f "$_mc_d/src/minecraft-renderer-$_mc_v.tar.gz" ]; then echo "$_mc_d/src/minecraft-renderer-$_mc_v.tar.gz"; return 0; fi
  done
  _mc_tgz=$base/minecraft-renderer-$_mc_v.tar.gz
  if [ ! -f "$_mc_tgz" ]; then
    mkdir -p "$base"
    curl -sfL --max-time 300 -o "$_mc_tgz.part" "$(mc_lock renderer.sources.source)" || { echo "the renderer's sources could not be fetched" >&2; return 1; }
    command mv -f "$_mc_tgz.part" "$_mc_tgz"
  fi
  echo "$_mc_tgz"
}

# When <tree> patches the renderer (patches/minecraft-renderer[@<version>].patch), or
# ORTHROS_MC_RENDERER_WORKERS=rebuild, the files of its pinned release its worker build takes (lock.json renderer
# workerBuildFiles: its build scripts and tsconfig.json, each checked by its SHA-256) in
# <tree>/generated/renderer-scripts/, at their paths in the release, from which renderer-workers.mjs rebuilds its worker
# bundles; else none.
mc_renderer_scripts() { # <tree> <engines dir>...
  _mc_t=$1; shift; _mc_out=$_mc_t/generated/renderer-scripts; _mc_patched=
  command rm -rf "$_mc_out"
  for _mc_f in "$_mc_t"/patches/minecraft-renderer.patch "$_mc_t"/patches/minecraft-renderer@*.patch; do
    if [ -f "$_mc_f" ]; then _mc_patched=1; fi
  done
  [ -n "$_mc_patched" ] || [ "${ORTHROS_MC_RENDERER_WORKERS:-}" = rebuild ] || return 0
  _mc_v=$(mc_lock renderer.version)
  _mc_tgz=$(mc_renderer_archive "$@") || return 1
  [ "$(mc_sha "$_mc_tgz")" = "$(mc_lock renderer.sources.sha256)" ] || echo "warning: $_mc_tgz differs from the lock's SHA-256 (GitHub's generated archive): its build files are checked one by one" >&2
  _mc_x=$(mktemp -d "$base/renderer-src.XXXXXX")
  tar -xzf "$_mc_tgz" -C "$_mc_x" --strip-components=1 --wildcards '*/scripts/*.mjs' '*/tsconfig.json'
  mkdir -p "$_mc_out"
  python3 -c 'import hashlib, json, os, shutil, sys
for rel, sha in json.load(open(sys.argv[1]))["client"]["renderer"]["workerBuildFiles"].items():
    got = hashlib.sha256(open(f"{sys.argv[2]}/{rel}", "rb").read()).hexdigest()
    if got != sha: sys.exit(f"renderer build file {rel}: SHA-256 {got}, the lock says {sha}")
    os.makedirs(os.path.dirname(f"{sys.argv[3]}/{rel}"), exist_ok=True)
    shutil.copy(f"{sys.argv[2]}/{rel}", f"{sys.argv[3]}/{rel}")' "$lock" "$_mc_x" "$_mc_out" || { command rm -rf "$_mc_x" "$_mc_out"; return 1; }
  command rm -rf "$_mc_x"
  if [ -n "$_mc_patched" ]; then _mc_why="renderer patched"; else _mc_why="ORTHROS_MC_RENDERER_WORKERS=rebuild"; fi
  echo "$_mc_why: its worker bundles will be rebuilt (build files of minecraft-renderer $_mc_v)"
}

# The game's entity models the renderer's patch draws (lock.json entityModels) in <tree>/generated/vanillaModels.json,
# those a join loads after the first download in vanillaLaterModels.json, and its keyframe animations in
# vanillaAnimations.json, which the client's bundler and renderer-workers.mjs put in place of the renderer's files of
# those names in src/three/entity/:
# read from the locked client jar by entity-models.mjs on this machine (Java 25; the jar, its version JSON and its
# libraries fetched from Mojang's servers once, each checked by its SHA-1, and the outputs kept, in the builds' cache),
# each checked by its SHA-256 — nothing read from Mojang's jar is in Git.
mc_entity_models() { # <tree>
  _mc_dir=$base/cache/mc-models; mkdir -p "$_mc_dir"
  # (the three files: what lock.json calls each, entity-models.mjs' option for it)
  _mc_kept() { echo "$_mc_dir/$(basename "$(mc_lock "entityModels.$1.file")" .json)-$(mc_lock "entityModels.$1.sha256").json"; }
  _mc_made=
  for _mc_k in output later animations; do
    _mc_c=$(_mc_kept $_mc_k)
    [ -f "$_mc_c" ] && [ "$(mc_sha "$_mc_c")" = "$(mc_lock entityModels.$_mc_k.sha256)" ] || _mc_made=needed
  done
  if [ -n "$_mc_made" ]; then
    node "$root/tools/minecraft/entity-models.mjs" --version "$(mc_lock entityModels.version)" \
      --out "$(_mc_kept output).part" --later-out "$(_mc_kept later).part" --animations-out "$(_mc_kept animations).part" ||
      { echo "the entity models could not be read from the game's client jar (tools/minecraft/entity-models.mjs)" >&2; return 1; }
    for _mc_k in output later animations; do
      _mc_c=$(_mc_kept $_mc_k)
      [ "$(mc_sha "$_mc_c.part")" = "$(mc_lock entityModels.$_mc_k.sha256)" ] ||
        { echo "entity-models.mjs wrote $(mc_sha "$_mc_c.part"), lock.json entityModels.$_mc_k says $(mc_lock entityModels.$_mc_k.sha256)" >&2; return 1; }
      command mv -f "$_mc_c.part" "$_mc_c"
    done
  fi
  for _mc_k in output later animations; do
    _mc_out=$1/$(mc_lock entityModels.$_mc_k.file); mkdir -p "$(dirname "$_mc_out")"
    command cp -f --remove-destination "$(_mc_kept $_mc_k)" "$_mc_out"
  done
  echo "entity models: $(mc_lock entityModels.output.file), $(mc_lock entityModels.later.file) and $(mc_lock entityModels.animations.file) from Minecraft $(mc_lock entityModels.version)'s client jar"
}

# Complete climate maps for datapack biomes, generated from the same pinned client jar as the models.
mc_biome_colormaps() { # <tree>
  _mc_out=$1/$(mc_lock biomeColormaps.file); _mc_want=$(mc_lock biomeColormaps.sha256)
  _mc_c=$base/cache/mc-models/biomeColormaps-$_mc_want.json
  if [ ! -f "$_mc_c" ] || [ "$(mc_sha "$_mc_c")" != "$_mc_want" ]; then
    node "$root/tools/minecraft/biome-colormaps.mjs" --out "$_mc_c" --cache "$base/cache/mc-models" || return 1
  fi
  mkdir -p "$(dirname "$_mc_out")"
  command cp -f --remove-destination "$_mc_c" "$_mc_out"
}

# The block textures larger in the game than in the client's assets package (lock.json blockTextures), from the same jar.
mc_block_textures() { # <tree>
  node "$root/tools/minecraft/block-textures.mjs" --out "$1/$(mc_lock blockTextures.dir)" --cache "$base/cache/mc-models"
}

# The client's minecraft-data with the versions after its pinned one (lock.json minecraftData: 26.2 through 26.4) in
# <tree>/vendor/, where its lockfile takes it (a `file:` dependency, the tarball's sha512 its integrity): the archive kept
# with the engines' sources (data/engines/src/<file>, backed up: the pieces it is made of live in an open pull request's
# branch), else the builds' cache, else made by minecraft-data.mjs build on this machine (its pieces fetched once from npm
# and the data's repository, each checked by its digest, kept in the builds' cache) — each checked by its SHA-256.
# vendor/ is never part of the tree's commits.
mc_minecraft_data() { # <tree>
  _mc_f=$(mc_lock minecraftData.output.file); _mc_want=$(mc_lock minecraftData.output.sha256)
  _mc_c=$base/cache/minecraft-data/$_mc_f _mc_src=
  for _mc_s in "$data/engines/src/$_mc_f" "$_mc_c"; do
    if [ -f "$_mc_s" ] && [ "$(mc_sha "$_mc_s")" = "$_mc_want" ]; then _mc_src=$_mc_s; break; fi
  done
  if [ -z "$_mc_src" ]; then
    node "$root/tools/minecraft/minecraft-data.mjs" build --out "$_mc_c" --cache "$base/cache/minecraft-data" ||
      { command rm -f "$_mc_c"; echo "the client's minecraft-data could not be made (tools/minecraft/minecraft-data.mjs build)" >&2; return 1; }
    _mc_src=$_mc_c
  fi
  mkdir -p "$1/vendor"; command cp -f --remove-destination "$_mc_src" "$1/vendor/$_mc_f"
  grep -qx '/vendor/' "$1/.git/info/exclude" 2>/dev/null || printf '/vendor/\n' >> "$1/.git/info/exclude"
  _mc_versions=$(python3 -c 'import json, sys; data = json.load(open(sys.argv[1]))["client"]["minecraftData"]; print(", ".join([*data["versions"], *data.get("derived", {})]))' "$lock")
  echo "minecraft-data: vendor/$_mc_f ($(mc_lock minecraftData.output.version), versions $_mc_versions added)"
}

# The metadata pnpm rewrites in place (node_modules/.modules.yaml, .pnpm/lock.yaml, the .bin shims…) made the tree's
# own: a dev tree's node_modules is hard-linked from the build tree's, and pnpm would write through to it.
mc_unshare_pnpm_meta() { # <tree>
  find "$1/node_modules" "$1/node_modules/.pnpm" "$1/node_modules/.bin" -maxdepth 1 -type f -links +1 2>/dev/null |
    while read -r _mc_f; do command cp -p "$_mc_f" "$_mc_f.unshared" && command mv -f "$_mc_f.unshared" "$_mc_f"; done
}

# container.sh's steps on <tree>, in the build container: Node 22 as the client's authors build it, capped in memory and
# processors; the tools' caches (pnpm itself, the game's jar the worldgen data is read from) kept in the builds' folder, the
# pnpm store in build/minecraft-pnpm-store/: on Orthros' own disk, there after a reboot, which empties /tmp (make clean takes it away;
# $ORTHROS_MC_PNPM_STORE for another place). Without the third-party worldgen datapack its build fetches by default (Terralith,
# gendata-ext.zip): single player generates the game's own terrain (GENDATA_EXT_URL=off — the build neither fetches nor
# ships it).
mc_container() { # <tree> <step>...
  _mc_t=$1; shift
  # (a git worktree has no data/: the main checkout's build/)
  _mc_store=$root/build; [ -d "$root/data/engines" ] || _mc_store=/srv/orthros/build
  _mc_store=${ORTHROS_MC_PNPM_STORE:-$_mc_store/minecraft-pnpm-store}
  mkdir -p "$_mc_store" "$base/cache"
  docker run --rm --memory "${ORTHROS_BUILD_MEM:-12g}" --cpus "${ORTHROS_BUILD_CPUS:-8}" \
    -v "$_mc_t:/app" -v "$_mc_store:/pnpm-store" -v "$base/cache:/root/.cache" -v "$root/tools/minecraft:/orthros:ro" \
    -w /app -e CI=true -e LOCAL_CONFIG_FILE=config.mcraft-only.json -e DISABLE_SERVICE_WORKER=true -e GENDATA_EXT_URL=off \
    -e ORTHROS_MC_RENDERER_WORKERS="${ORTHROS_MC_RENDERER_WORKERS:-}" -e ORTHROS_DEP="${ORTHROS_DEP:-}" \
    -e ORTHROS_DEP_DIR="${ORTHROS_DEP_DIR:-}" -e ORTHROS_DEP_LOCK_BASE="${ORTHROS_DEP_LOCK_BASE:-}" \
    node:22-alpine sh /orthros/container.sh "$@"
}

# What a build must have made: the page, its sound map (with the sound pack's version, its files on this site), the
# renderer's worker bundles; and single player's server (Space Squid, its `createMCServer`) out of the scripts the page
# loads first — a chunk of its own, loaded when single player opens (the client's src/localServerLoader.ts): ~0.33 MB on
# the wire before the title screen, 4 s of an 85 KB/s link, that a static import of it would silently put back. And
# what a first visit downloads within its ceiling (lock.json firstDownload: first-download.mjs says what came in).
mc_check_dist() { # <dist>
  for _mc_f in index.html sounds.js mesher.js mesherWasm.js lightOwnerWorker.js threeWorker.js textures/block/straw_bed.png; do
    [ -f "$1/$_mc_f" ] || { echo "the build made no $1/$_mc_f" >&2; return 1; }
  done
  grep -qF "\"sounds/$(mc_lock sounds.id)/\"" "$1/sounds.js" && grep -qF "\"$(mc_lock sounds.version)\":{" "$1/sounds.js" ||
    { echo "$1/sounds.js is not the sound map of the sound pack (tools/minecraft/sounds.mjs map)" >&2; return 1; }
  for _mc_f in $(grep -o '<script[^>]* src="[^"]*"' "$1/index.html" | sed 's/.* src="//; s/"$//; s/^\.\///' | grep '^static/js/'); do
    ! grep -qF createMCServer "$1/$_mc_f" ||
      { echo "$1/$_mc_f, loaded with the page, holds single player's server: it belongs in its chunk (localServerLoader.ts)" >&2; return 1; }
  done
  node "$root/tools/minecraft/first-download.mjs" "$1" --check --cache "$base/cache/first-download"
  # (single player's redstone tables, read from the game's own classes: those lock.json client.redstoneTables pins)
  node "$root/tools/minecraft/redstone-tables.mjs" --check "$1/../node_modules/flying-squid/dist/lib/redstone" > /dev/null
  # (and where its vehicles seat their riders: client.ridingTables)
  node "$root/tools/minecraft/riding-tables.mjs" --check "$1/../node_modules/flying-squid/dist/lib/vehicles" > /dev/null
  # (and what light does in each block: client.lightTables)
  node "$root/tools/minecraft/light-tables.mjs" --check "$1/../node_modules/flying-squid/dist/lib/light" > /dev/null
  # (what its commands know of the game — tags, components —, from the game's own data: lock.json client.commandTables)
  node "$root/tools/minecraft/command-tables.mjs" --check "$1/../node_modules/flying-squid/dist/lib/commands" > /dev/null
}
