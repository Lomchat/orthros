#!/usr/bin/env node
// Teaches a server what a game reads in play, by playing it (docs/slow-network.md "Learned by playing"): each scenario is
// played in Node, without a browser nor a picture (tools/bench/startbench.mjs --reads), and the files read from its load on
// are reported as a player's session reports its own (POST /api/prefetch/<manifest>): the next players' browsers have
// them before the game asks. In play a file that is not there yet stops the picture for a round trip — several in a row
// when a unit appears for the first time (its model, its animations, its textures).
//   node tools/ops/learn-play.mjs <manifest> --scenarios <file,...> [--server http://127.0.0.1:8095] [--coords 1024,768]
//     [--games-dir data/games] [--save <a profile past the game's intro, copied>] [--limit <s>] [--parallel 1] [--out <dir>] [--dry]
//   --dry: played and counted, nothing reported (--reads <file,...>: reports earlier runs' files instead of playing)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { treeFiles } from '../../src/vfs/game-tree.js';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; }, has = (k) => args.includes('--' + k);
const name = args[0], server = opt('server', 'http://127.0.0.1:8095'), scenarios = (opt('scenarios') ?? '').split(',').filter(Boolean);
if (!name || name.startsWith('--') || !(scenarios.length || opt('reads'))) { console.error('usage: learn-play.mjs <manifest> --scenarios <file,...> [--server <url>] [--save <profile>] [--dry]'); process.exit(2); }
const root = path.resolve(new URL('../..', import.meta.url).pathname), PIECE = 65536;
const out = opt('out') ?? fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'learn-play-'));
if (!opt('out')) process.on('exit', () => fs.rmSync(out, { recursive: true, force: true }));
/** Phases before the match: the boot and the menus are the browser sessions' own to teach (a Node start is another one). */
const BEFORE = new Set(['start', 'menu', 'profile', 'setup']);
/** When a player's match begins at the earliest, about: play is learned after every start's reads (ms from the session's start). */
const LOAD_AT = 200_000;

const play = (scenario, i) => new Promise((resolve) => {
  const save = path.join(out, `save-${i}`), reads = path.join(out, `reads-${i}.jsonl`);
  fs.rmSync(save, { recursive: true, force: true }); if (opt('save')) fs.cpSync(opt('save'), save, { recursive: true }); else fs.mkdirSync(save, { recursive: true });
  const p = spawn('nice', ['-n', '10', process.execPath, '--v8-pool-size=2', path.join(root, 'tools/bench/startbench.mjs'), name, '--games-dir', opt('games-dir', path.join(root, 'data/games')), '--save', save, '--until-api', 'none', '--child',
    '--gfx', 'recorder', '--input', scenario, '--coords', opt('coords', '1024,768'), '--limit', opt('limit', '1700'), '--cold', '--translators', '1', '--reads', reads], { cwd: root, stdio: ['ignore', fs.openSync(path.join(out, `log-${i}.txt`), 'w'), 'inherit'] });
  p.on('exit', (code) => { console.log(`${path.basename(scenario)}: played, exit ${code}`); fs.rmSync(save, { recursive: true, force: true }); resolve(reads); });
});
async function report(file) {
  if (!fs.existsSync(file)) { console.log(`${path.basename(file)}: nothing read, nothing reported`); return; }
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !BEFORE.has(r.ph));
  if (!rows.length) { console.log(`${path.basename(file)}: no match reached, nothing reported`); return; }
  const t0 = rows[0].at, tree = await (await fetch(`${server}/api/tree/${name}`)).json(), size = new Map([...treeFiles(tree)].map((f) => [f.path.toLowerCase(), [f.path, f.size]]));
  const reads = []; let lost = 0;
  for (const r of rows) { const f = size.get(r.f); if (!f) { lost++; continue; } const a = r.b * PIECE; if (a < f[1]) reads.push([f[0], a, Math.min(f[1], a + PIECE), LOAD_AT + r.at - t0]); }
  console.log(`${path.basename(file)}: ${reads.length} pieces of ${new Set(reads.map((r) => r[0])).size} files read from the load on${lost ? ` (${lost} not the game's)` : ''}`);
  if (has('dry')) return;
  const session = 'play-' + crypto.randomBytes(8).toString('hex');
  for (let i = 0; i < reads.length; i += 5000) { const res = await fetch(`${server}/api/prefetch/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session, reads: reads.slice(i, i + 5000) }) }); if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`); }
}
if (opt('reads')) for (const f of opt('reads').split(',')) await report(f);
else {
  let next = 0;
  await Promise.all(Array.from({ length: Number(opt('parallel', 1)) }, async () => { while (next < scenarios.length) { const i = next++; await report(await play(path.resolve(scenarios[i]), i)); } }));
}
