#!/bin/sh
# The steps of a web client build inside its container (tools/minecraft/lib.sh mc_container: node:22-alpine, the
# client's tree at /app, this folder at /orthros read only, the shared pnpm store at /pnpm-store), in the order given.
#   deps        the dependency patches (patches/*.patch) declared in package.json and the lockfile (dep-patches.mjs)
#   install     pnpm install --frozen-lockfile
#   build       pnpm build
#   workers     the renderer's worker bundles rebuilt from its patched sources, when it is patched (renderer-workers.mjs)
#   dep-open    pnpm patch $ORTHROS_DEP: an editable copy of that dependency in /app/.orthros-deps/$ORTHROS_DEP_DIR
#   dep-commit  pnpm patch-commit of that copy: patches/<name>[@<version>].patch (then deps and install)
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
    build) pnpm build ;;
    workers) node /orthros/renderer-workers.mjs ;;
    dep-open) pnpm patch "$ORTHROS_DEP" --edit-dir "/app/.orthros-deps/$ORTHROS_DEP_DIR" ;;
    dep-commit) need_git; pnpm patch-commit "/app/.orthros-deps/$ORTHROS_DEP_DIR" ;;
    *) echo "container.sh: unknown step $step" >&2; exit 2 ;;
  esac
done
