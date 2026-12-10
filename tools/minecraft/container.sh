#!/bin/sh
# The steps of a web client build inside its container (tools/minecraft/lib.sh mc_container: node:22-alpine, the
# client's tree at /app, this folder at /orthros read only, the shared pnpm store at /pnpm-store), in the order given.
#   deps        the dependency patches (patches/*.patch) declared in package.json and the lockfile (dep-patches.mjs sync;
#               $ORTHROS_DEP_LOCK_BASE: the lockfile nothing but patch hashes may differ from, a dev tree's baseline)
#   install     pnpm install --frozen-lockfile
#   sounds      the sound map, generated/sounds.js, from generated/sounds-upstream.js and generated/sound-pack/ (lib.sh
#               mc_sounds_map) with the installed minecraft-data's sound ids (sounds.mjs map)
#   build       pnpm build
#   workers     the renderer's worker bundles rebuilt from its patched sources, when it is patched (renderer-workers.mjs)
#   dep-open    an editable copy of $ORTHROS_DEP in /app/.orthros-deps/$ORTHROS_DEP_DIR, the tree's patch of it applied
#               (dep-patches.mjs open)
#   dep-commit  that copy's whole change as the package's patch file, declared and relocked (dep-patches.mjs commit)
set -eu
corepack enable
corepack prepare "$(node -p 'require("./package.json").packageManager')" --activate >/dev/null
pnpm config set store-dir /pnpm-store >/dev/null
# (pnpm fetches the dependencies from git repositories with git, which the image has not)
need_git() { command -v git >/dev/null || apk add --no-cache git >/dev/null; }
for step; do
  case $step in
    deps) node /orthros/dep-patches.mjs sync ;;
    install) need_git; pnpm install --frozen-lockfile ;;
    sounds) node /orthros/sounds.mjs map /app ;;
    build) pnpm build ;;
    workers) node /orthros/renderer-workers.mjs ;;
    dep-open) need_git; node /orthros/dep-patches.mjs open "$ORTHROS_DEP" "$ORTHROS_DEP_DIR" ;;
    dep-commit) need_git; node /orthros/dep-patches.mjs commit "$ORTHROS_DEP_DIR" ;;
    *) echo "container.sh: unknown step $step" >&2; exit 2 ;;
  esac
done
