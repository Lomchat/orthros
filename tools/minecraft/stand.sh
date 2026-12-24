#!/bin/bash
# A whole Minecraft site in scratch, to be played by tools/minecraft/play.mjs without touching the live one: an Orthros
# server of this checkout with accounts of its own, the private worlds' manager on the installed game server, and
# optionally a copy of the shared server (FC2M2) restored from a backup. Several stands run side by side, each on its
# own ports and in its own folder, /tmp/orthros-scratch/mcstand/<n>/.
#   stand.sh start <n> [--engine <release>] [--engines <dir>] [--fc2m2 <restored server folder>] [--java-heap <MB>]
#                      [--worlds '<JSON>'] [--force]    (a stand another checkout started is left alone without --force)
#   stand.sh restart <n> site|manager|fc2m2 [--engine <release>] [--engines <dir>]
#   stand.sh rcon <n> <command>            FC2M2's copy's console
#   stand.sh status <n>
#   stand.sh stop <n> [--rm]
# Stand n (1-19): the site on http://127.0.0.1:<8700+10n>, whose Minecraft page is /ports/minecraft/<version>/; the
# manager on 26000+200n, its worlds on +1..+8 (their consoles on +101..+108); FC2M2's copy on +50 (its console on +60).
# --engine: the web client's release instead of the live manifest's (dev.sh serve's build: --engine
# minecraft-web-client-dev --engines /tmp/orthros-scratch/mcdev/<tree>/engines). --worlds: settings of the private worlds
# in place of the live ones ('{"maxRunning": 2}'). The games folder is a copy of the live
# one's Minecraft version, its manifest pointing at this stand's ports: nothing here reaches the live servers.
# FC2M2's copy needs a folder first: tools/backup.sh restore <snapshot> /srv/minecraft_servers/server_pc --to <dir>.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd) live=/srv/orthros
cmd=${1:?usage: stand.sh start|restart|rcon|status|stop <n> …}; n=${2:?a stand number, 1 to 19}; shift 2
case $n in [1-9]|1[0-9]) ;; *) echo "a stand is 1 to 19" >&2; exit 2 ;; esac
D=/tmp/orthros-scratch/mcstand/$n site=$((8700 + 10 * n)) base=$((26000 + 200 * n))
engine='' engines='' fc2m2='' heap=1536 rm=0 what='' worlds='' force=0
if [ "$cmd" = rcon ]; then
  exec node --input-type=module -e '
    const [root, port, ...command] = process.argv.slice(1);
    const { rconClient } = await import(`${root}/src/server/ports/minecraft-worlds.js`);
    const c = await rconClient({ port: Number(port), password: "stand" });
    console.log(await c.command(command.join(" "))); c.close();' -- "$root" $((base + 60)) "$@"
fi
[ "$cmd" = restart ] && { what=${1:?site, manager or fc2m2}; shift; }
while [ $# -gt 0 ]; do
  case $1 in
    --engine) engine=$2; shift 2 ;;
    --engines) engines=$2; shift 2 ;;
    --fc2m2) fc2m2=$2; shift 2 ;;
    --java-heap) heap=$2; shift 2 ;;
    --worlds) worlds=$2; shift 2 ;;
    --rm) rm=1; shift ;;
    --force) force=1; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
java=/usr/lib/jvm/java-25-openjdk-amd64/bin/java

run() { # <name> <command…>: detached, its log and PID kept
  local name=$1; shift
  nohup nice -n 10 "$@" > "$D/$name.log" 2>&1 < /dev/null & echo $! > "$D/$name.pid"
}
running() { local p; p=$(cat "$D/$1.pid" 2>/dev/null) && [ -n "$p" ] && kill -0 "$p" 2>/dev/null; }
halt() { # <name>: only a process this stand started (its command line or folder names the stand)
  running "$1" || { command rm -f "$D/$1.pid"; return 0; }
  local p; p=$(cat "$D/$1.pid")
  if tr '\0' ' ' < "/proc/$p/cmdline" | grep -q "mcstand/$n/" || [ "$(readlink "/proc/$p/cwd")" = "$D/fc2m2" ]; then
    kill "$p"; for _ in $(seq 60); do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
    kill -0 "$p" 2>/dev/null && kill -9 "$p"
  else echo "$1: process $p is not this stand's, left alone" >&2; fi
  command rm -f "$D/$1.pid"
}
wait_port() { for _ in $(seq "$2"); do (exec 3<> "/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0; sleep 0.5; done; return 1; }
# (what was given at the start is what a restart keeps)
remember() { [ -n "$engine" ] && echo "$engine" > "$D/engine"; [ -n "$engines" ] && echo "$engines" > "$D/engines"; [ -n "$worlds" ] && echo "$worlds" > "$D/worlds.json"; return 0; }

games() {
  mkdir -p "$D/games"; command rm -rf "$D/games/minecraft"; cp -r "$live/data/games/minecraft" "$D/games/minecraft"
  python3 - "$D/games/minecraft/manifest.json" "$base" "$(cat "$D/engine" 2>/dev/null || true)" "$(cat "$D/worlds.json" 2>/dev/null || echo '{}')" <<'PY'
import json, sys
path, base, engine, worlds = sys.argv[1], int(sys.argv[2]), sys.argv[3], json.loads(sys.argv[4])
m = json.load(open(path))
for v in m['versions']:
    mc = v['minecraft']
    if engine: mc['engine'] = engine
    if mc.get('worlds'): mc['worlds'].update(worlds, control=base, ports=[base + 1, base + 8])
    for i, s in enumerate(mc.get('servers', [])): s['port'] = base + 50 + i
text = json.dumps(m, indent=1, ensure_ascii=False)
open(path, 'w').write(text)
PY
}
start_site() {
  games
  (cd "$root" && run site node src/server/server.js --port "$site" --games-dir "$D/games" --engines-dir "$(cat "$D/engines" 2>/dev/null || echo $live/data/engines)" \
    --accounts "$D/accounts" --telemetry "$D/telemetry" --minecraft-packs "$D/packs" --admins boss)
  wait_port "$site" 60 || { tail -5 "$D/site.log" >&2; return 1; }
}
start_manager() {
  (cd "$root" && run manager node tools/minecraft/worlds.mjs minecraft-survie --games-dir "$D/games" --engines-dir "$live/data/engines" --state "$D/state" --java "$java")
  wait_port "$base" 60 || { tail -5 "$D/manager.log" >&2; return 1; }
}
start_fc2m2() {
  (cd "$D/fc2m2" && run fc2m2 "$java" -Xms512M "-Xmx${heap}M" -XX:+UseG1GC -jar paper.jar --nogui)
  wait_port $((base + 50)) 360 && wait_port $((base + 60)) 60 || { tail -15 "$D/fc2m2.log" >&2; return 1; }
}
copy_fc2m2() { # its own copy: ports, a console password of its own, local connections only, no statistics sent
  mkdir -p "$D/fc2m2"
  cp -a "$fc2m2/." "$D/fc2m2/"; command rm -rf "$D/fc2m2/logs" "$D/fc2m2/world/session.lock"
  python3 - "$D/fc2m2" "$base" <<'PY'
import os, re, sys
d, base = sys.argv[1], int(sys.argv[2])
p = f'{d}/server.properties'; t = open(p, encoding='utf-8').read()
for k, v in {'server-ip': '127.0.0.1', 'server-port': base + 50, 'query.port': base + 50, 'enable-rcon': 'true', 'rcon.port': base + 60, 'rcon.password': 'stand'}.items():
    line = f'{k}={v}'
    t, found = re.subn(rf'(?m)^{re.escape(k)}=.*$', line, t)
    if not found: t += f'\n{line}\n'
open(p, 'w', encoding='utf-8').write(t); os.chmod(p, 0o600)
b = f'{d}/plugins/bStats/config.yml'
if os.path.exists(b):
    t = open(b).read(); open(b, 'w').write(re.sub(r'(?m)^enabled:.*$', 'enabled: false', t))
PY
}

case $cmd in
  start)
    "$live/tools/mem-check.sh" -q 20 || { echo "not enough free memory for a stand (tools/mem-check.sh)" >&2; exit 1; }
    # (several agents at once: the stand of one is not another's to stop)
    if running site && [ "$(cat "$D/owner" 2>/dev/null)" != "$root" ] && [ "$force" = 0 ]; then
      echo "stand $n is in use, started from $(cat "$D/owner" 2>/dev/null || echo another checkout): take another number, or --force" >&2; exit 1
    fi
    for what in site manager fc2m2; do halt "$what"; done
    command rm -rf "$D"; mkdir -p "$D/accounts" "$D/telemetry" "$D/state" "$D/packs"; echo "$root" > "$D/owner"; remember
    [ -n "$fc2m2" ] && copy_fc2m2
    start_site; start_manager
    if [ -n "$fc2m2" ]; then start_fc2m2; fi
    sh -c "exec '$0' status '$n'" ;;
  restart)
    remember; halt "$what"
    case $what in site) start_site ;; manager) games; start_manager ;; fc2m2) start_fc2m2 ;; *) echo "restart: site, manager or fc2m2" >&2; exit 2 ;; esac ;;
  status)
    for what in site manager fc2m2; do [ -e "$D/$what.pid" ] && { running "$what" && echo "$what: running ($(cat "$D/$what.pid"))" || echo "$what: STOPPED ($D/$what.log)"; }; done
    echo "site http://127.0.0.1:$site/ports/minecraft/minecraft-survie/  worlds' state $D/state  manager $base  FC2M2's copy $((base + 50)) (console: stand.sh rcon $n …)" ;;
  stop)
    for what in site manager fc2m2; do halt "$what"; done
    [ "$rm" = 1 ] && command rm -rf "$D"; true ;;
  *) echo "unknown command $cmd" >&2; exit 2 ;;
esac
