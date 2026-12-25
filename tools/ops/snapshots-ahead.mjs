#!/usr/bin/env node
// The shared snapshots of a version of Orthros not deployed yet, made ahead of its deploy (docs/snapshot.md "Made ahead of a
// deploy"). A change to a state-owning source gives every game version a new snapshot key: deployed as it is, each new
// player starts cold until the publishing sessions have remade them, one at a time (an hour, 2026-12-25). Here the same
// sessions run against a private server of this tree (127.0.0.1, a copy of the site's learned data, so the same first-launch
// profiles and the same keys the deployed server will compute), several at once; --install then puts their snapshots into
// the site's store, where the running server does not see them (another key) and the restarted one finds them.
//   node tools/ops/snapshots-ahead.mjs --learn /var/lib/orthros/learn --out /tmp/orthros-scratch/<task>
//     [--games-dir <dir>] [--langs fr] [--only <manifest,...>] [--parallel 2] [--port 8980] [--plan] [--install]
//   --langs: the languages made (the others are made after the deploy, by the site); --plan: only say what is missing (its keys), against the site's own store; --install: put what is ready there (on its
//   own too, after a run without it); --parallel: sessions at once (each waits for its browser slot).
// Exit code 1 when one of them could not be made (the site then makes it after the deploy, as before).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from '../../src/server/server.js';

const args = process.argv.slice(2), opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; }, has = (k) => args.includes('--' + k);
const site = opt('learn'), out = opt('out'), langs = opt('langs', 'fr').split(',');
if (!site || !out) { console.error('usage: snapshots-ahead.mjs --learn <the site\'s learned data> --out <scratch dir> [--plan] [--install]'); process.exit(2); }
const root = path.resolve(new URL('../..', import.meta.url).pathname), only = opt('only')?.split(',').filter(Boolean) ?? null;
const learn = path.join(out, 'learn'), store = path.join(learn, 'snapshots'), siteStore = path.join(site, 'snapshots');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const EXTS = ['.gz', '.br', '.brp', '.brp.json', '.json']; // (the record last: what makes the others count)

// The learned data as the site has them now, its snapshots left out — but what plan() reads beside them.
fs.mkdirSync(store, { recursive: true });
for (const f of fs.readdirSync(site, { withFileTypes: true })) if (f.isFile() && !f.name.endsWith('.tmp')) fs.copyFileSync(path.join(site, f.name), path.join(learn, f.name));
for (const f of ['learned-scenarios.json', 'mode-use.json']) if (fs.existsSync(path.join(siteStore, f))) fs.copyFileSync(path.join(siteStore, f), path.join(store, f));

const server = createServer({ gamesDir: opt('games-dir'), learnDir: learn, snapshotJobs: 'queue', warmJobs: { delayMs: 1e9, langs, only: only ?? undefined }, prewarmSrc: false, contentTwins: false, access: false });
await new Promise((r) => server.listen(Number(opt('port', 8980)), '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}`, baseOf = (dir, j) => path.join(dir, j.name, `${j.lang || 'none'}-${j.key}`);
let failed = 0;
try {
  const missing = (await server.warmer.plan()).filter((j) => j.kind === 'publish' && (!j.lang || langs.includes(j.lang))), onSite = missing.filter((j) => fs.existsSync(baseOf(siteStore, j) + '.json')), due = missing.filter((j) => !onSite.includes(j));
  for (const j of onSite) log(`${j.name} ${j.lang} ${j.mode || '-'}: key ${j.key} is on the site already`);
  for (const j of due) log(`${j.name} ${j.lang} ${j.mode || '-'}: key ${j.key} to make`);
  if (!has('plan') && due.length) {
    for (const j of due) server.snapshotJobs.want(j.name, j.lang, j.key, 'publish', { mode: j.mode });
    const code = await new Promise((r) => spawn('node', [path.join(root, 'tools/snapshot-jobs.mjs'), '--queue', path.join(store, 'queue.json'), '--server', url, '--once', '--parallel', opt('parallel', '2')], { cwd: root, stdio: 'inherit' }).on('exit', r).on('error', () => r(-1)));
    if (code) log(`the sessions' runner ended with ${code}`);
  }
  if (!has('plan')) {
    // (made by this run or an earlier one in the same folder: what the plan no longer lists as missing)
    const still = new Set((await server.warmer.plan()).filter((j) => j.kind === 'publish').map((j) => j.key));
    failed = due.filter((j) => still.has(j.key)).length;
    for (const j of due) log(`${j.name} ${j.lang} ${j.mode || '-'}: ${still.has(j.key) ? 'NOT made' : `${(fs.statSync(baseOf(store, j) + '.br').size / 1e6).toFixed(0)} MB`}`);
  }
  if (has('install')) install();
} finally { server.closeAllConnections?.(); server.close(); }
process.exit(failed ? 1 : 0);

/** Every snapshot of this folder's store the site has not, its record last, owned as the site's store is. */
function install() {
  const own = fs.statSync(siteStore);
  for (const name of fs.readdirSync(store, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    const to = path.join(siteStore, name);
    if (!fs.existsSync(to)) { fs.mkdirSync(to); fs.chownSync(to, own.uid, own.gid); }
    for (const f of fs.readdirSync(path.join(store, name))) {
      const base = /^(.+-[0-9a-f]{32})\.json$/.exec(f)?.[1]; // (`.brp.json` has a dot more)
      if (!base || fs.existsSync(path.join(to, f)) || !fs.existsSync(path.join(store, name, base + '.brp.json'))) continue;
      for (const e of EXTS) { const t = path.join(to, base + e); fs.copyFileSync(path.join(store, name, base + e), t + '.new'); fs.chownSync(t + '.new', own.uid, own.gid); fs.renameSync(t + '.new', t); }
      log(`installed: ${name}/${base}`);
    }
  }
}
