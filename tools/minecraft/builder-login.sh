#!/bin/sh
# Gives the builder (orthros-minecraft-builder.service, which has a user of its own and sees no home) what it runs with,
# as root before it starts, then each time the login is renewed (orthros-minecraft-builder-login.service, and @.path):
# - Claude Code's program, the newest its installer keeps in $ORTHROS_BUILDER_CLAUDE (a hard link: nothing is copied);
# - its login, a copy of the .credentials.json of $ORTHROS_BUILDER_LOGIN, a Claude Code configuration folder: it lasts
#   some hours, and whoever holds the account renews it there. Not needed when /etc/orthros-minecraft-builder.env has a
#   CLAUDE_CODE_OAUTH_TOKEN (`claude setup-token`, a year).
set -eu
to=/run/orthros-minecraft-builder user=orthros-builder state=/var/lib/orthros-minecraft-builder
versions=${ORTHROS_BUILDER_CLAUDE:-/root/.local/share/claude/versions}
newest=$(find "$versions" -maxdepth 1 -type f -size +1M -printf '%f\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1)
[ -n "$newest" ] || { echo "no Claude Code in $versions" >&2; exit 1; }
install -d -m 755 "$state"; install -d -o "$user" -g "$user" -m 700 "$to"
if ! [ "$versions/$newest" -ef "$state/claude" ]; then ln -f "$versions/$newest" "$state/claude.new"; mv -f "$state/claude.new" "$state/claude"; echo "Claude Code $newest"; fi
[ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || exit 0
from=${ORTHROS_BUILDER_LOGIN:?ORTHROS_BUILDER_LOGIN: a Claude Code configuration folder}/.credentials.json
new=$(mktemp "$to/.credentials.XXXXXX"); trap 'rm -f "$new"' EXIT
cat "$from" > "$new"; chown "$user:$user" "$new"; chmod 400 "$new"; mv -f "$new" "$to/.credentials.json"; trap - EXIT
