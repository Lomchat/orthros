#!/usr/bin/env node
// Runs the shared snapshots' publishing sessions a sandboxed Orthros server queued (server --snapshot-queue, docs/snapshot.md
// stage 3): reads its queue file every 30 s and runs each request once, one at a time, through the browser slot guard
// (tools/snapshot-publish.mjs: the project's browser budget and load limit apply). Outside the server's sandbox: it needs
// the Playwright browsers and the shared /tmp of the slots. A session's time (`timeout`) begins once it has its slot: on a busy
// server the wait can last hours, and the server is told so (/api/warm-job), else every deploy made on such a day left the
// games without their snapshots (2026-12-24: seven sessions in a row ended by the time spent waiting).
//   node tools/snapshot-jobs.mjs --queue <learn>/snapshots/queue.json --server http://127.0.0.1:8095 [--once] [--parallel <n>]
//   --once: the requests there now, then exit; --parallel: sessions at once (1: the service's)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { learnCommand, learnTimeout } from '../src/server/warm-jobs.js';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const queue = opt('queue'), server = opt('server'), once = args.includes('--once');
if (!queue || !server) { console.error('usage: snapshot-jobs.mjs --queue <file> --server <url> [--once]'); process.exit(2); }
const root = new URL('..', import.meta.url).pathname;
const done = new Set(), STARTED = '[browser slot]'; // (tokens run by this runner; said by a session that has its slot)
const log = (...a) => console.log(new Date().toISOString(), ...a);
const run = (j) => new Promise((resolve) => {
  // ('learn': headless runs of the version's first minutes and learn scenarios against that server, which learns from
  // the reads — warm-jobs.js, tools/warm-learn.mjs)
  const scratch = j.kind === 'learn' ? fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'warm-learn-')) : null;
  const a = scratch ? [String(learnTimeout(root, j.name)), ...learnCommand(j.name, server, j.token, scratch, j.lang)]
    : ['1500', 'node', 'tools/snapshot-publish.mjs', j.name, '--url', server, '--lang', j.lang, '--key', j.key, '--token', j.token, ...(j.mode ? ['--screen', j.mode] : [])];
  const tell = (state) => fetch(`${server}/api/warm-job?token=${j.token}&state=${state}`, { method: 'POST' }).catch(() => {});
  const p = spawn(path.join(root, 'tools/with-browser-slot.sh'), ['sh', '-c', `echo ${STARTED}; exec timeout "$@"`, 'sh', ...a], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let state = 'waiting'; tell(state); const beat = setInterval(() => tell(state), 600e3); // (those behind it wait with it)
  const out = (d) => { if (d.includes(STARTED)) { state = 'running'; tell('started'); d = Buffer.from(d.toString().replace(STARTED, 'has a browser')); } for (const l of d.toString().split('\n').filter((x) => x && !(scratch && x.startsWith('[t=')))) log(`${j.name} ${j.lang}: ${l.slice(0, 300)}`); };
  p.stdout.on('data', out); p.stderr.on('data', out);
  const end = (code) => { clearInterval(beat); tell('ended'); if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); resolve(code); };
  p.on('exit', end); p.on('error', () => end(-1));
});
// The folders of sessions killed without a chance to clean up (3 GB each): a session lasts 25 minutes at most.
const sweep = () => { const dir = '/tmp/orthros-scratch'; try { for (const f of fs.readdirSync(dir)) if (/^(snapshot-publish|warm-learn)-/.test(f) && Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 6 * 3600e3) fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch { /* the next one */ } };
/** One lane: a session at a time, for as long as there are requests (the service: for ever). */
const lane = async () => {
  for (;;) {
    let jobs = [];
    try { jobs = JSON.parse(fs.readFileSync(queue, 'utf8')).jobs ?? []; } catch { /* none yet */ }
    const j = jobs.find((x) => !done.has(x.token) && !x.ended && Date.now() - x.at < 2 * 3600e3);
    if (j) { // (one, then the queue read again: hours may have gone by)
      sweep();
      done.add(j.token);
      log(`${j.name} ${j.lang}: ${j.kind === 'learn' ? 'learn session' : 'publishing the snapshot'} of key ${j.key}`);
      log(`${j.name} ${j.lang}: exit ${await run(j)}`);
      continue;
    }
    if (once) break;
    await new Promise((r) => setTimeout(r, 30000));
  }
};
await Promise.all(Array.from({ length: Math.max(1, Number(opt('parallel', 1))) }, lane));
