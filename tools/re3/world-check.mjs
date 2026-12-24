// Several players in an re3 port's shared world (docs/mmo.md) without a browser: one engine a player, each a Node process
// (node-engine.mjs: the real WebAssembly, the real link, nothing drawn), on a test server. Seconds a scenario instead of
// the minutes tools/re3/mmo-check.mjs needs with a software GPU, no browser slot; what is drawn stays mmo-check's.
// The server is its own by default — this tree's, a free port, its accounts and world in scratch, removed at the end —,
// so that several runs go side by side; --url and --admins (its admins.json) name another test server.
//   node tools/re3/world-check.mjs [--url http://127.0.0.1:<port> --admins <test server's admins.json>]
//     [--scenario seats,sync,…|soak] [--players 2] [--seconds 60] [--seed 1] [--fps 60|20] [--engine <release>] [--games <folder>]
// Scenarios: see SCENARIOS below. `soak`: the players play at random near one another — cars taken, driven, shared, left,
// shots, deaths, clothes — for --seconds, every engine watched: one that answers no more for 10 s is profiled with
// Linux perf and its functions printed (an endless loop's), one that fails tells its error.
// One CHECK line (JSON) a check, RESULTS at the end; exit 0 when every check passed. Never the live server: its admins file
// is refused.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2);
const arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const seconds = Number(arg('--seconds', 60)), count = Number(arg('--players', 2)), fps = arg('--fps', '60');
const games = path.resolve(arg('--games', path.join(here, '../../data/games')));
const manifest = JSON.parse(fs.readFileSync(path.join(games, 'vice-city-orthros/manifest.json'), 'utf8'));
const release = path.resolve(arg('--engine', path.join(here, '../../data/engines', manifest.versions[0].re3.engine)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6), ...a);
let seed = Number(arg('--seed', 1)) >>> 0;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }, pick = (a) => a[Math.floor(rnd() * a.length)];
export const dist = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : Infinity);
const HOTEL = [233.5, -1278.45, 11.0], STREET = [228.0, -1255.0, 10.5], ROAD = [246.0, -1282.0, 10.9], LOT = [277.0, -1175.0, 10.9], NORTH = [-834.8, 1306.9, 11.2], SEA = [700.0, -1100.0, 6.5];

const checks = [];
function check(scenario, name, ok, detail = {}) {
  checks.push({ scenario, name, ok: !!ok }); log(ok ? 'CHECK ok  ' : 'CHECK FAIL', `${scenario}: ${name}`, ok && !args.includes('--verbose') ? '' : JSON.stringify(detail).slice(0, 1200));
  return !!ok;
}

// ---------------------------------------------------------------- the server
let url = arg('--url'), admins = arg('--admins'), server = null, scratch = null;
async function ownServer() {
  scratch = fs.mkdtempSync(path.join(fs.mkdirSync('/tmp/orthros-scratch/world-check', { recursive: true }) ?? '/tmp/orthros-scratch/world-check', 'w-'));
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: n } = s.address(); s.close(() => r(n)); }); });
  server = spawn(process.execPath, [path.join(here, '../../src/server/server.js'), '--port', String(port), '--games-dir', games, '--engines-dir', path.dirname(release), '--accounts', path.join(scratch, 'accounts'), '--open', '--br-cache', 'off', '--builds', 'off', '--covers', 'off', '--no-home-preload'],
    { cwd: path.join(here, '../..'), stdio: ['ignore', fs.openSync(path.join(scratch, 'server.log'), 'w'), 'inherit'] });
  url = `http://127.0.0.1:${port}`; admins = path.join(scratch, 'accounts/mmo/admins.json');
  for (let i = 0; i < 200; i++) { if (await fetch(`${url}/api/config`).then((r) => r.ok, () => false)) return; await sleep(100); }
  throw new Error('the test server did not start');
}

// ---------------------------------------------------------------- the players
const players = [];
async function account(i) {
  const name = `node${i}x${Math.floor(Date.now() / 1000) % 100000}`, password = Math.random().toString(36).repeat(3);
  const r = await fetch(`${url}/api/account/register`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify({ username: name, password }) });
  if (!r.ok) throw new Error(`account: ${r.status} ${await r.text()}`);
  return { name, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
function start(i, { name, cookie }) {
  const p = { i, tag: 'ABCDEFGH'[i], name, cookie, state: null, at: Date.now(), logs: [], exit: null, errors: [] };
  p.child = spawn(process.execPath, ['--perf-basic-prof', path.join(here, 'node-engine.mjs'), '--engine', release, '--games', games, '--url', url, '--cookie', cookie, '--fps', String(p.fps = fps)], { stdio: ['pipe', 'pipe', 'pipe'] });
  p.child.stderr.resume();
  let rest = '';
  p.child.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n'); rest = lines.pop();
    for (const line of lines) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.state) { p.state = m.state; p.at = Date.now(); p.updates = (p.updates ?? 0) + 1; }
      else if (m.log !== undefined) { p.logs.push(m.log); if (p.logs.length > 200) p.logs.shift(); }
      else if (m.perf) { p.perf = m; p.perfAt?.(m); }
      else if (m.exit !== undefined) { p.exit = m; log(p.tag, 'ENGINE STOPPED', String(m.error ?? m.exit).slice(0, 3000)); }
    }
  });
  p.child.on('exit', (code) => { p.exit ??= { exit: code }; });
  p.send = (o) => { if (!p.exit) p.child.stdin.write(JSON.stringify(o) + '\n'); };
  p.cmd = (cmd) => p.send({ cmd });
  p.key = (key, down) => p.send({ key, down });
  p.press = async (key, ms = 120) => { p.key(key, true); await sleep(ms); p.key(key, false); };
  /** waits for `ok(state)`, at most `ms` */
  p.until = async (ok, ms = 8000) => { const end = Date.now() + ms; for (;;) { let v = false; try { v = p.state && ok(p.state); } catch { v = false; } if (v) return true; if (p.exit || Date.now() > end) return false; await sleep(50); } };
  /** the next state told, at least `ms` later */
  p.fresh = async (ms = 0) => { await sleep(ms); const n = p.updates ?? 0; const end = Date.now() + 5000; while ((p.updates ?? 0) < n + 2 && Date.now() < end && !p.exit) await sleep(25); return p.state; };
  /** its work a frame over the next `ms` (node-engine.mjs perf) */
  p.measure = async (ms) => {
    const ask = () => new Promise((r) => { p.perfAt = r; p.send({ perf: true }); setTimeout(() => r(null), 5000); });
    await ask();
    // (the instructions of its process, whatever else the machine does: Linux perf)
    const count = await new Promise((r) => { let t = ''; const c = spawn('perf', ['stat', '-x', ',', '-e', 'instructions:u', '-p', String(p.child.pid), '--', 'sleep', String(ms / 1000)]); c.stderr.on('data', (d) => { t += d; }); c.on('error', () => r(0)); c.on('exit', () => r(Number(/^(\d+)/m.exec(t)?.[1] ?? 0))); });
    if (!count) await sleep(ms);
    const m = await ask(); if (m) m.perf.Minstr = +(count / 1e6 / Math.max(1, m.perf.frames)).toFixed(2);
    return m;
  };
  /** this engine's copy of the player `q` */
  p.sees = (q) => p.state?.players?.find((x) => x.name === q.name) ?? null;
  players.push(p);
  return p;
}
/** What an engine that answers no more is doing: its processor use, its last log lines, its functions (Linux perf). */
async function stackOf(p) {
  const ticks = () => { const f = fs.readFileSync(`/proc/${p.child.pid}/stat`, 'utf8').split(') ')[1].split(' '); return Number(f[11]) + Number(f[12]); };
  const c0 = ticks(); await sleep(1000);
  const out = [`processor ${ticks() - c0} %`, ...p.logs.slice(-6).map((l) => `log: ${l}`)];
  // (V8's inspector does not stop optimized WebAssembly: Linux perf does, with the names V8 writes — /tmp/perf-<pid>.map)
  const data = path.join('/tmp/orthros-scratch/world-check', `perf-${p.child.pid}.data`);
  const run = (cmd, a) => new Promise((r) => { let t = ''; const c = spawn(cmd, a); c.stdout.on('data', (d) => { t += d; }); c.on('error', () => r('')); c.on('exit', () => r(t)); });
  await run('perf', ['record', '-o', data, '-g', '-F', '499', '-p', String(p.child.pid), '--', 'sleep', '2']);
  const flat = await run('perf', ['report', '-i', data, '--no-children', '-g', 'none', '--stdio', '--percent-limit', '2']), one = await run('perf', ['script', '-i', data]);
  out.push(...flat.split('\n').filter((l) => /%/.test(l)).slice(0, 12).map((l) => l.trim().replace(/\s+/g, ' ')));
  const stacks = one.split('\n\n').map((b) => b.split('\n').slice(1).map((l) => /^\s*[0-9a-f]+ (.*?)(\+0x\S+)? \(/.exec(l)?.[1]).filter(Boolean)).filter((x) => x.length > 2);
  out.push(...stacks.filter((_, i) => i % Math.ceil(stacks.length / 4) === 0).map((x) => 'stack: ' + x.slice(0, 16).join(' < ')));
  return out;
}

const joined = (p) => p.until((s) => s.inWorld === true, 60000);
async function join(p, skin = '') { p.cmd(`join ${p.name}${skin ? ` ${skin}` : ''}`); return joined(p); }
/** the players put side by side, each seeing the others there */
async function gather(place = STREET, apart = 2.5) {
  players.forEach((p, i) => p.cmd(`tp ${place[0] + i * apart} ${place[1]} ${place[2]}`));
  const all = async () => { for (const p of players) for (const q of players) if (p !== q && !await p.until(() => dist(p.sees(q)?.pos, q.state.pos) < 2, 8000)) return false; return true; };
  return all();
}
/** the networked entity `id` as `p` has it, near him */
const near = (p, id) => (p.state?.near ?? []).find((e) => e.id === id) ?? null;
const veh = (p) => p.state?.playerVehicle ?? 0;
/** a player put at a few metres of another one's side */
async function stand(p, q, side) { const m = q.state.pos; p.cmd(`tp ${m[0] + side} ${m[1] + 0.5} ${m[2] + 0.3}`); await p.until((s) => dist(s.pos, q.state.pos) < 5, 4000); await sleep(700); }
/** a car next to `p`, `p` its driver */
async function drive(p, model = 191) { p.cmd(`car ${model}`); return p.until((s) => (s.playerVehicle ?? 0) !== 0, 15000); }

// ---------------------------------------------------------------- the scenarios
const SCENARIOS = {
  /** each sees the other where it is; one leaves, comes back */
  async basic() {
    check('basic', 'each sees the others where they are (2 m)', await gather(), players.map((p) => ({ tag: p.tag, pos: p.state?.pos, sees: players.filter((q) => q !== p).map((q) => p.sees(q)?.pos) })));
  },
  /** a car driven by A: B beside him at the enter key, C behind; they ride along; off again; a full one refuses; two at the
   * wheel at the same moment: one drives, the same one for all, the other rides */
  async seats() {
    const [A, B, C] = players, id = () => veh(A);
    await gather(ROAD, 6);
    if (!check('seats', 'A drives a car', await drive(A, 130), { v: veh(A) })) return;
    const beside = (p, side) => stand(p, A, side);
    await beside(B, 3); await B.until(() => near(B, id()), 8000);
    await B.press('KeyF');
    check('seats', 'B gets in beside A, a passenger', await B.until((s) => s.playerVehicle === id() && s.riding === true, 3000), { b: B.state.playerVehicle, a: id(), riding: B.state.riding });
    check('seats', 'A sees B on the seat beside him, B sees A at the wheel', await A.until(() => A.sees(B)?.seated === id() && A.sees(B).seat === 1 && A.sees(B).visible) && await B.until(() => B.sees(A)?.seated === id() && B.sees(A).seat === 0 && B.sees(A).visible),
      { A: A.sees(B), B: B.sees(A) });
    if (C) {
      await beside(C, -3); await C.press('KeyF');
      check('seats', 'C gets in behind', await C.until((s) => s.playerVehicle === id(), 3000) && await A.until(() => A.sees(C)?.seat === 2) && await B.until(() => B.sees(C)?.seat === 2), { a: A.sees(C), b: B.sees(C) });
    }
    const from = A.state.pos, owner = () => (A.state.near ?? []).find((e) => e.id === id());
    A.key('KeyW', true); await sleep(2500); A.key('KeyW', false); A.key('Space', true); await sleep(1500); A.key('Space', false); await A.fresh(1200);
    const went = dist(from, A.state.pos);
    check('seats', 'the car drives on with them in it, at the same place for all (1 m), still A\'s', went > 5 && await B.until((s) => dist(s.pos, A.state.pos) < 1.8 && dist(near(B, id())?.p, owner()?.p) < 1) && owner()?.copy === false && near(B, id())?.copy === true,
      { went, A: A.state.pos, B: B.state.pos, a: owner(), b: near(B, id()) });
    await B.press('KeyF');
    check('seats', 'B gets off beside the car, on foot for A', await B.until((s) => !s.playerVehicle, 3000) && await A.until(() => A.sees(B)?.seated === 0 && A.sees(B).visible && dist(A.sees(B).pos, B.state.pos) < 1), { b: B.state.pos, a: A.sees(B) });
    if (C) { await C.press('KeyF'); await C.until((s) => !s.playerVehicle, 3000); }
    // (a motorbike has one seat behind: the third player stays on foot)
    if (C) {
      await A.press('KeyF'); await A.until((s) => !s.playerVehicle, 6000); await gather(NORTH, 6); await sleep(1500);
      await drive(A, 191); await beside(B, 2); await B.until(() => near(B, id())); await B.press('KeyF'); await B.until((s) => s.playerVehicle === id(), 3000);
      await beside(C, -2); await C.press('KeyF'); await sleep(1500);
      check('seats', 'a motorbike takes one passenger, the next one is told it is full', B.state.playerVehicle === id() && !C.state.playerVehicle && C.state.chat?.some((l) => /place|seat/.test(JSON.stringify(l))), { b: B.state.playerVehicle, c: C.state.playerVehicle, chat: C.state.chat });
      await B.press('KeyF'); await B.until((s) => !s.playerVehicle, 3000);
    }
    // (an empty car, both at its doors, the enter key at the same moment)
    await A.press('KeyF'); await A.until((s) => !s.playerVehicle, 6000); await gather(LOT, 9); await sleep(1500);
    await drive(A, 130); const car = id(); await A.press('KeyF'); await A.until((s) => !s.playerVehicle, 6000); await A.fresh(800);
    const m = near(A, car)?.p; if (!m) { check('seats', 'an empty car for two', false, A.state.near); return; }
    A.cmd(`tp ${m[0] - 2.2} ${m[1]} ${m[2] + 0.4}`); B.cmd(`tp ${m[0] + 2.2} ${m[1]} ${m[2] + 0.4}`); await B.until(() => near(B, car)); await sleep(1200);
    await Promise.all([A.press('KeyF'), B.press('KeyF')]); await sleep(7000); await Promise.all([A.fresh(), B.fresh()]);
    const wheel = players.slice(0, 2).filter((p) => p.state.playerVehicle === car && !p.state.riding);
    const agree = players.slice(0, 2).every((p) => { const q = p === A ? B : A, x = p.sees(q); return q.state.playerVehicle ? x?.seated === q.state.playerVehicle && x.visible : x?.seated === 0 && x.visible; });
    check('seats', 'two take the wheel at once: one drives, both see the same', wheel.length === 1 && agree, { drives: wheel.map((p) => p.tag), A: [A.state.playerVehicle, A.state.riding, A.sees(B)], B: [B.state.playerVehicle, B.state.riding, B.sees(A)] });
  },
  /** the driver away, both away, the driver gone, a boat boarded from the sea: his passenger stays in the world */
  async away() {
    const [A, B] = players, id = () => veh(A);
    const aboard = async (place, model) => {
      await gather(place, 6);
      if (!await drive(A, model)) return false;
      await stand(B, A, 3); await B.until(() => near(B, id()), 8000);
      await B.press('KeyF');
      return B.until((s) => s.playerVehicle === id() && s.riding === true, 4000);
    };
    const walks = async () => { await B.until((s) => s.menuActive === false, 4000); const from = B.state.pos; B.key('KeyW', true); await sleep(1800); B.key('KeyW', false); await B.fresh(1000); return dist(from, B.state.pos) > 1; };
    if (!check('away', 'B rides with A', await aboard(ROAD, 130), { a: id(), b: B.state.playerVehicle, A: A.state.pos, B: B.state.pos, near: near(B, id()), chat: B.state.chat })) return;
    A.cmd('menu'); await A.until((s) => s.menuActive === true); await sleep(3000); await B.fresh();
    check('away', 'A in his pause menu: B stays in the car, still A\'s', B.state.playerVehicle === id() && B.state.riding === true && near(B, id())?.copy === true, { b: B.state.playerVehicle, riding: B.state.riding, near: near(B, id()) });
    await A.press('Escape'); await A.until((s) => s.menuActive === false, 4000);
    const from = A.state.pos; A.key('KeyW', true); await sleep(2000); A.key('KeyW', false); A.key('Space', true); await sleep(1500); A.key('Space', false); await A.fresh(1000); await B.fresh();
    check('away', 'A back: they drive on together', dist(from, A.state.pos) > 4 && B.state.playerVehicle === id() && dist(A.state.pos, B.state.pos) < 1.8, { went: dist(from, A.state.pos), A: A.state.pos, B: B.state.pos });
    B.cmd('menu'); await B.until((s) => s.menuActive === true); A.cmd('leave'); await A.until((s) => s.inWorld === false, 15000); await sleep(1500); await B.press('Escape');
    const free = await B.until((s) => s.menuActive === false, 4000); if (veh(B)) { await B.press('KeyF'); await B.until((s) => !s.playerVehicle, 6000); }
    check('away', 'A gone while B paused: B on foot, and walks', free && !veh(B) && await walks(), { b: B.state.pos, v: veh(B), menu: B.state.menuActive });
    await join(A); if (!check('away', 'B rides with A again', await aboard(NORTH, 130), { a: id(), b: B.state.playerVehicle })) return;
    A.cmd('leave'); await A.until((s) => s.inWorld === false, 15000); await sleep(2500); await B.fresh();
    const left = veh(B); if (left) { await B.press('KeyF'); await B.until((s) => !s.playerVehicle, 6000); }
    check('away', 'A gone while they ride: B gets off, and walks', !veh(B) && await walks(), { left, b: B.state.pos, v: veh(B) });
    await join(A);
    A.cmd(`tp ${SEA.join(' ')}`); B.cmd(`tp ${SEA[0] + 9} ${SEA[1]} ${SEA[2]}`); await sleep(2500);
    if (!check('away', 'A at the helm of a boat', await drive(A, 160), { a: A.state.pos, v: id() })) return;
    const m = A.state.pos; B.cmd(`tp ${m[0] + 5} ${m[1]} ${SEA[2]}`); await B.until(() => near(B, id()), 8000); await sleep(1500);
    await B.press('KeyF');
    check('away', 'B, swimming, gets in his boat', await B.until((s) => s.playerVehicle === id() && s.riding === true, 4000) && await A.until(() => A.sees(B)?.seated === id()), { b: B.state.pos, v: veh(B), a: A.state.pos, near: near(B, id()) });
  },
  /** where the others show a player and his car, at 60 and at 20 frames a second: standing, and once stopped after a drive */
  async sync() {
    const [A, B] = players;
    await gather(ROAD, 6);
    for (const slow of [60, 20]) {
      A.send({ fps: slow }); await gather(ROAD, 6);
      if (!veh(A)) await drive(A, 130);
      const errors = [];
      A.key('KeyW', true);
      for (let i = 0; i < 8; i++) { await sleep(400); const s = B.sees(A); errors.push(s?.visible && s.seated ? 0 : 1); }
      A.key('KeyW', false); A.key('Space', true); await sleep(1800); A.key('Space', false); await A.fresh(1500); await B.fresh();
      const a = near(A, veh(A)), b = near(B, veh(A));
      check('sync', `${slow} fps: the car and its driver where they are (0.5 m), seen in it all along`, dist(a?.p, b?.p) < 0.5 && dist(B.sees(A)?.pos, A.state.pos) < 1.8 && errors.every((e) => !e), { a, b, errors, sees: B.sees(A) });
    }
    A.send({ fps: Number(fps) });
    const car = veh(A); await A.press('KeyF'); await A.until((s) => !s.playerVehicle, 6000);
    A.key('KeyW', true); await sleep(1500); A.key('KeyW', false); await A.fresh(1200); await B.fresh();
    check('sync', 'the car left where it was left, the player where he walked (0.5 m)', dist(near(A, car)?.p, near(B, car)?.p) < 0.5 && dist(B.sees(A)?.pos, A.state.pos) < 0.5, { a: near(A, car), b: near(B, car), A: A.state.pos, seen: B.sees(A)?.pos });
  },
  /** Tab held: the weapons and the map over the game, which goes on — he walks —, the others on the map; let go: gone */
  async overlay() {
    const [A, B] = players;
    if (veh(A)) { await A.press('KeyF'); await A.until((s) => !s.playerVehicle, 6000); }
    await gather(ROAD, 6); await A.fresh(500);
    const from = A.state.pos;
    A.key('Tab', true);
    const shown = await A.until((s) => s.inventory?.open === true && s.window === 'inventory', 3000);
    A.key('KeyW', true); await sleep(1800); A.key('KeyW', false); await A.fresh();
    check('overlay', 'Tab held: shown, the player walks on', shown && A.state.inventory.open && dist(from, A.state.pos) > 1.5 && A.state.inventory.controls === 0, { inventory: A.state.inventory, went: dist(from, A.state.pos) });
    check('overlay', 'the others on its map', A.state.inventory.map.players.length === players.length - 1, A.state.inventory.map);
    const hand = A.state.inventory.weapons.find((w) => w[0] === A.state.inventory.inHand);
    await A.press('KeyJ');
    check('overlay', 'J: the weapon in hand on the ground (or taken by the other), out of his weapons', hand?.[1] > 0 && await A.until((s) => s.inventory.last.weapon === hand[1] && s.inventory.last.pickup !== 'none' && !s.inventory.weapons.some((w) => w[1] === hand[1]), 4000), { hand, inventory: A.state.inventory });
    A.key('Tab', false);
    check('overlay', 'Tab let go: gone', await A.until((s) => s.inventory?.open === false && s.window === 'none', 3000), A.state.inventory);
    A.key('Digit9', true); await sleep(100); A.key('Digit9', false);
    check('overlay', 'the teleport\'s map has them too', await A.until((s) => s.teleportMap?.players?.length === players.length - 1, 4000), { map: A.state.teleportMap, window: A.state.window });
    A.key('Digit9', true); await sleep(100); A.key('Digit9', false);
    check('overlay', 'how many play is known', players.every((p) => p.state.online === players.length), players.map((p) => p.state.online));
  },
  /** clothes changed in the game: seen by the others, kept through a death and a new connection — an outfit of the player's
   * and an ordinary pedestrian's look alike */
  async clothes() {
    const [A, B] = players;
    await gather(ROAD, 4);
    for (const skin of ['army', 'IGBudy3', 'BMYBB'].slice(0, args.includes('--long') ? 3 : 2)) {
      B.cmd(`dressingwear ${skin}`);
      const same = (x) => String(x ?? '').toLowerCase() === skin.toLowerCase();
      if (!check('clothes', `${skin}: worn, seen by A`, await A.until(() => same(A.sees(B)?.skin) && same(A.sees(B)?.resolved?.name), 6000), A.sees(B))) continue;
      const life = A.sees(B).state?.life; B.cmd('die'); await A.until(() => A.sees(B)?.dead === true, 6000);
      const back = await B.until((s) => s.health > 0 && A.sees(B)?.state?.life !== life, 25000); await sleep(3500);
      check('clothes', `${skin}: kept after a death`, back && same(A.sees(B)?.skin) && same(B.state.me?.skin) && same(B.state.localSkin), { me: B.state.me?.skin, local: B.state.localSkin, seen: A.sees(B)?.skin });
      B.cmd('leave'); await B.until((s) => s.inWorld === false, 10000);
      check('clothes', `${skin}: kept after leaving and coming back`, await join(B) && await A.until(() => same(A.sees(B)?.skin), 8000) && await B.until((s) => same(s.localSkin), 8000), { me: B.state.me?.skin, local: B.state.localSkin, seen: A.sees(B)?.skin });
      await gather(ROAD, 4);
    }
  },
  /** the quality's own level: a screen held at 30 images a second keeps its picture, a machine that gains by it goes down
   * and stays there, then comes back up once fast (the frame rate made here from the level the engine is at) */
  async quality() {
    const [A] = players, q = () => A.state.adaptive;
    await gather(STREET, 6); A.send({ fps: 30 });
    check('quality', 'held at 30: three tries, undone', await A.until(() => q()?.undone === 1, 30000) && q().level === 0, q());
    await sleep(4000); check('quality', 'and no other for now', q().level === 0 && q().drops === 3, q());
    const gains = [24, 28, 33, 48, 60, 60, 60], seen = [];
    const follow = async (ms, rate) => { const end = Date.now() + ms; let last = -1; while (Date.now() < end) { await A.fresh(300); const l = q().level; if (l !== last) { A.send({ fps: rate(l) }); seen.push(l); last = l; } } };
    A.cmd('render adaptive 0'); A.cmd('render adaptive 1'); await follow(16000, (l) => gains[l]);
    const down = q().level; await follow(8000, (l) => gains[l]);
    check('quality', 'slow: down to where 40 images a second hold, and there', down >= 3 && q().level === down && q().undone === 1, { seen, q: q() });
    await follow(30000, () => 60);
    check('quality', 'fast again: the player\'s own settings', q().level === 0, { seen, q: q() });
  },
  /** the engine's work a frame (the processor's: nothing is drawn, a WebGL call costs a function's) at a few places, day and
   * night, everyone there; no check: numbers to compare two engines, run one after the other */
  async cost() {
    const [A] = players;
    for (const p of players) p.cmd('render adaptive 0');
    for (const [name, place, hour] of [['ocean day', ROAD, 12], ['ocean night', ROAD, 23], ['downtown day', NORTH, 12], ['downtown night', NORTH, 23]]) {
      await gather(place, 5); A.cmd(`time ${hour} 0`); await sleep(5000);
      const m = await Promise.all(players.map((p) => p.measure(6000)));
      log('COST', name.padEnd(14), m.map((x, i) => `${players[i].tag} ${x?.perf.Minstr} M instructions a frame, ${x?.perf.p50} ms (95 %: ${x?.perf.p95}), ${x?.perf.draws} draws, ${x?.perf.gl} GL calls, ${x?.rssMB} MB`).join(' | '), A.state?.world?.clock);
    }
  },
  async soak() {
    const end = Date.now() + seconds * 1000; let bad = 0; const [A] = players;
    await gather();
    for (let n = 1; Date.now() < end && !bad; n++) {
      const a = A.state?.pos;
      for (const p of players) {
        if (p.exit) { bad++; check('soak', `${p.tag} keeps running`, false, p.exit); continue; }
        if (Date.now() - p.at > 10000) { bad++; log(p.tag, 'ANSWERS NO MORE'); fs.writeFileSync(`/tmp/orthros-scratch/world-check/hung-${process.pid}-${p.tag}.json`, JSON.stringify({ state: p.state, others: players.filter((q) => q !== p).map((q) => q.state), logs: p.logs }, null, 1)); for (const s of await stackOf(p).catch((e) => [String(e?.message ?? e)])) log(p.tag, 'STACK', s); check('soak', `${p.tag} keeps answering`, false, { ms: Date.now() - p.at }); continue; }
        const r = rnd(), me = p.state?.pos; if (!me) continue;
        if (a && p !== A && dist(me, a) > 30 && r < 0.6) p.cmd(`tp ${a[0] + 2.5} ${a[1] + 1.5} ${a[2] + 0.5}`);
        else if (r < 0.08) p.cmd(`car ${pick([130, 131, 191, 193, 145, 160, 175, 210])}`);
        else if (r < 0.34) p.press('KeyF', 150);
        else if (r < 0.70) p.press('KeyW', 600 + rnd() * 2500);
        else if (r < 0.80) p.press(pick(['KeyA', 'KeyD']), 500);
        else if (r < 0.85) p.press('KeyS', 900);
        else if (r < 0.90) { p.cmd('weapon 26 200'); const q = pick(players.filter((x) => x !== p)); if (q.state?.slot >= 0) p.cmd(`aim ${q.state.slot}`); for (let k = 0; k < 4; k++) setTimeout(() => p.cmd('fire'), 200 + k * 150); }
        else if (r < 0.92) p.cmd('jump');
        else if (r < 0.94) p.press('Tab', 900);
        else if (r < 0.95) p.cmd(`dressingwear ${pick(['player', 'army', 'cop', 'IGBudy3', 'medic'])}`);
        else if (r < 0.965) p.cmd('die');
        else if (r < 0.98) p.send({ fps: pick([60, 30, 20, 12]) });
      }
      if (n % 12 === 0) log(players.map((p) => `${p.tag} fps ${p.state?.fps} hp ${p.state?.health} veh ${veh(p) || '-'} copies ${p.state?.puppets?.peds}/${p.state?.puppets?.vehicles} at ${(p.state?.pos ?? []).map(Math.round)}`).join(' | '));
      await sleep(500);
    }
    if (!bad) check('soak', `${players.length} players, ${seconds} s: every engine still running`, true);
  },
};

let code = 1;
try {
  if (!url) await ownServer();
  if (admins && /^\/(var\/lib|srv\/orthros\/(?!\.claude))/.test(path.resolve(admins))) throw new Error('--admins: never the live server\'s');
  const who = await Promise.all(Array.from({ length: count }, (_, i) => account(i)));
  if (admins) { fs.mkdirSync(path.dirname(admins), { recursive: true }); fs.writeFileSync(admins, JSON.stringify(who.map((w) => w.name.toLowerCase())) + '\n'); }
  who.forEach((w, i) => start(i, w));
  const ready = await Promise.all(players.map((p) => p.until((s) => s.mode !== undefined, 30000)));
  if (!ready.every(Boolean)) throw new Error('an engine did not start');
  const inWorld = await Promise.all(players.map((p) => join(p)));
  if (!check('setup', `${count} players in the shared world`, inWorld.every(Boolean), players.map((p) => ({ mode: p.state?.mode, link: p.state?.link, exit: p.exit, log: p.logs.slice(-3) })))) throw new Error('not joined');
  for (const name of arg('--scenario', 'basic').split(',')) {
    if (!SCENARIOS[name]) throw new Error(`--scenario ${name}: one of ${Object.keys(SCENARIOS).join(', ')}`);
    try { await SCENARIOS[name](); } catch (e) { check(name, 'run', false, { error: e.stack }); }
  }
} catch (e) { check('setup', 'run', false, { error: e.message }); } finally {
  const failed = checks.filter((c) => !c.ok);
  log('RESULTS', JSON.stringify({ passed: checks.length - failed.length, failed: failed.length, seconds: Math.round((Date.now() - t0) / 1000) }));
  code = failed.length ? 1 : 0;
  for (const p of players) { p.send({ stop: true }); setTimeout(() => p.child.kill('SIGKILL'), 1500).unref(); }
  await Promise.race([Promise.all(players.map((p) => (p.child.exitCode !== null ? null : new Promise((r) => p.child.on('exit', r))))), sleep(2500)]);
  for (const p of players) fs.rmSync(`/tmp/perf-${p.child.pid}.map`, { force: true }); // (V8's names, --perf-basic-prof)
  server?.kill(); if (scratch && !args.includes('--keep')) fs.rmSync(scratch, { recursive: true, force: true });
}
process.exit(code);
