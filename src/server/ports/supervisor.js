// The lifecycle the ports' server managers share (tools/goldsrc/server.mjs: a GoldSrc version's dedicated servers and
// the rooms players create; tools/minecraft/worlds.mjs: the Minecraft ports' private worlds): native servers started on
// demand as child processes, each on a port of the version's range (the first free slot), stopped after a while
// without a player (SIGTERM, then SIGKILL if it stays), an HTTP control for the Orthros server on 127.0.0.1 only
// (JSON), and every child stopped when the manager is (systemd's SIGTERM). Only what both do is here: a manager
// keeps its own servers' settings, commands and probes.
import http from 'node:http';

/**
 * A child process stopped: `signal` (SIGTERM), then SIGKILL `graceMs` later if it is still there. A promise of its
 * exit (at once for a child that has exited already).
 */
export function stopChild(child, { signal = 'SIGTERM', graceMs = 10000 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, graceMs);
    kill.unref?.();
    child.once('exit', () => { clearTimeout(kill); resolve(); });
    try { child.kill(signal); } catch { clearTimeout(kill); resolve(); }
  });
}

/** The first slot in [first, last] that `taken(slot)` does not hold, or null when all are. */
export function freeSlot(taken, first, last) {
  for (let slot = first; slot <= last; slot++) if (!taken(slot)) return slot;
  return null;
}

/**
 * A server's idle time, followed from its player count at each probe (`state.idleSince`: since when it has had none,
 * 0 while it has some): true once it has had none for `seconds`.
 */
export function idleFor(state, players, seconds, now = Date.now()) {
  if (players > 0) { state.idleSince = 0; return false; }
  if (!state.idleSince) state.idleSince = now;
  return now - state.idleSince > seconds * 1000;
}

/** A request's JSON body, at most `max` bytes: its value, or a rejection { status: 400 | 413, error }. */
export function readJson(req, max = 4096) {
  return new Promise((resolve, reject) => {
    let body = '', over = false;
    req.on('data', (d) => { if (over) return; body += d; if (body.length > max) { over = true; reject(Object.assign(new Error('too large'), { status: 413, error: 'size' })); req.destroy(); } });
    req.on('end', () => {
      if (over) return;
      if (!body) { resolve(null); return; }
      try { resolve(JSON.parse(body)); } catch { reject(Object.assign(new Error('not JSON'), { status: 400, error: 'json' })); }
    });
    req.on('error', (e) => { if (!over) reject(e); });
  });
}

/**
 * The manager's HTTP control on `host`:`port` (127.0.0.1: the Orthros server only): `route(req, url, res)` gives
 * [status, json] (or a promise of it), or undefined once it answered `res` itself (a stream); an error thrown with
 * { status, error } is answered so, any other 500. Unknown paths: the route's own 404.
 */
export function controlServer(port, route, { host = '127.0.0.1', log = (m) => console.error(m) } = {}) {
  const server = http.createServer((req, res) => {
    const send = (status, body) => { if (res.headersSent || res.destroyed) return; res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    let url; try { url = new URL(req.url ?? '/', 'http://control'); } catch { send(400, { error: 'path' }); return; }
    Promise.resolve().then(() => route(req, url, res)).then((out) => { if (out) send(out[0], out[1]); }, (error) => {
      if (!error?.status) log(`control ${req.method} ${url.pathname}: ${error?.stack ?? error}`);
      if (res.headersSent) res.destroy(); else send(error?.status ?? 500, { error: error?.error ?? 'error' });
    });
  });
  server.listen(port, host);
  return server;
}

/**
 * The manager stopped by systemd (SIGTERM) or by hand (SIGINT): `stopAll()` asks every child to stop (it may save
 * first), the process exits once `alive()` says none is left, or after `graceMs` with `killAll()` first.
 */
export function onShutdown({ stopAll, alive, killAll, graceMs = 8000, before = () => {} }) {
  let down = false;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    if (down) return; down = true;
    before();
    stopAll();
    const done = setInterval(() => { if (!alive()) process.exit(0); }, 200);
    setTimeout(() => { clearInterval(done); killAll(); process.exit(0); }, graceMs);
  });
  return { get down() { return down; } };
}
