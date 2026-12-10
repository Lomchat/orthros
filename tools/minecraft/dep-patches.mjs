#!/usr/bin/env node
// The web client's dependency patches (docs/browser-ports.md, "Minecraft ports"): pnpm's own patches of its
// node_modules packages, files `patches/<name>[@<version>].patch` of the client's tree (its authors have three; Orthros'
// come with tools/minecraft/src-patches, as new files of that folder). What pnpm derives from them — package.json's
// `pnpm.patchedDependencies` and the lockfile's patch hashes — is made here, at each build, from the files present:
// two src-patches that each patch a dependency then never touch the same lines (a lockfile carried by each would clash
// on every package depending on both).
//   node dep-patches.mjs sync    (in the build container, the client's tree as the current directory: build.sh, dev.sh)
// Every file of patches/ is declared (a new one under pnpm's key for its name: `<name>@<version>`, or `<name>` for all
// its versions; an entry whose file is gone is dropped). When the lockfile's patch hashes differ from the files, pnpm writes it again (`install
// --lockfile-only`), and nothing else may change: the packages and versions it resolves are compared before and after
// (only patch hashes, the patched list and `transitivePeerDependencies` may differ), else the old files are put back and
// the build stops. The install itself stays `--frozen-lockfile`.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** pnpm's key for a patch file it named: `@scope__name@1.2.3.patch` → `@scope/name@1.2.3`. */
export const patchKeyOf = (file) => file.replace(/\.patch$/, '').replace(/^@([^_/]+)__/, '@$1/');

/**
 * A pnpm lockfile (YAML of maps, `- ` lists and one-line values) as one line per value, each with the keys leading to
 * it: `snapshots > 'a@1.0.0' > dependencies > b = 2.0.0`. Order-free and exact about where each value sits.
 * @param {string} text
 */
export function flattenLockfile(text) {
  const out = [], stack = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    const at = stack.map((s) => s.key).join(' > ');
    if (line.startsWith('- ')) { out.push(`${at} [] ${line.slice(2)}`); continue; }
    // (a key ends at the first colon followed by a space or the line's end: `pkg@https://…(x@1):` is one key)
    const m = /^((?:'[^']*'|"[^"]*"|[^:'"]|:(?! |$))+?):(?: (.*))?$/.exec(line);
    if (!m) { if (out.length) out[out.length - 1] += ` ${line}`; continue; } // (a value folded on the next line)
    if (m[2] === undefined || m[2] === '') stack.push({ indent, key: m[1] });
    else out.push(`${at ? `${at} > ` : ''}${m[1]} = ${m[2]}`);
  }
  return out;
}

/**
 * What differs between two lockfiles beyond the dependency patches: `-` lines only in the first, `+` only in the second.
 * @param {string} before @param {string} after
 */
export function lockfileDrift(before, after) {
  const norm = (text) => flattenLockfile(text)
    .filter((l) => !l.startsWith('patchedDependencies') && !/ > transitivePeerDependencies \[\] /.test(l))
    .map((l) => l.replace(/\(patch_hash=[0-9a-f]+\)/g, ''));
  const count = new Map();
  for (const l of norm(before)) count.set(l, (count.get(l) ?? 0) + 1);
  for (const l of norm(after)) count.set(l, (count.get(l) ?? 0) - 1);
  return [...count].filter(([, n]) => n).flatMap(([l, n]) => Array(Math.abs(n)).fill(`${n > 0 ? '-' : '+'} ${l}`)).sort();
}

/** The lockfile's `patchedDependencies`: key → { hash, path }. */
export function lockedPatches(text) {
  const out = {};
  for (const l of flattenLockfile(text)) {
    const m = /^patchedDependencies > (.+) > (hash|path) = (.+)$/.exec(l);
    if (m) (out[m[1].replace(/^'(.*)'$/, '$1')] ??= {})[m[2]] = m[3];
  }
  return out;
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

function sync() {
  const pkgText = fs.readFileSync('package.json', 'utf8'), lockText = fs.readFileSync('pnpm-lock.yaml', 'utf8');
  const pkg = JSON.parse(pkgText), declared = pkg.pnpm?.patchedDependencies ?? {};
  const files = fs.existsSync('patches') ? fs.readdirSync('patches').filter((f) => f.endsWith('.patch')).sort() : [];
  const wanted = {};
  for (const [key, file] of Object.entries(declared)) {
    if (!fs.existsSync(file)) console.log(`dependency patch ${key}: ${file} is gone, its entry dropped`);
    else if (Object.values(wanted).includes(file)) console.log(`dependency patch ${key}: ${file} is declared already, entry dropped`);
    else wanted[key] = file;
  }
  for (const f of files) if (!Object.values(wanted).includes(`patches/${f}`)) wanted[patchKeyOf(f)] = `patches/${f}`;
  if (!same(wanted, declared)) {
    pkg.pnpm = { ...pkg.pnpm, patchedDependencies: wanted };
    fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  }
  const expected = Object.fromEntries(Object.entries(wanted).map(([k, file]) => [k, JSON.stringify({ hash: sha256(file), path: file })]));
  const locked = Object.fromEntries(Object.entries(lockedPatches(lockText)).map(([k, v]) => [k, JSON.stringify({ hash: v.hash, path: v.path })]));
  const names = Object.keys(wanted).sort().join(', ');
  if (same(expected, locked)) { console.log(`dependency patches (${names}): lockfile up to date`); return; }
  // (pnpm resolves the dependencies from git repositories with git: the build image has none)
  if (spawnSync('git', ['--version']).status !== 0) spawnSync('apk', ['add', '--no-cache', 'git'], { stdio: 'ignore' });
  console.log(`dependency patches (${names}): the lockfile written again by pnpm`);
  const r = spawnSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile'], { encoding: 'utf8' });
  const after = fs.existsSync('pnpm-lock.yaml') ? fs.readFileSync('pnpm-lock.yaml', 'utf8') : '';
  const drift = r.status === 0 ? lockfileDrift(lockText, after) : [];
  const nowLocked = Object.fromEntries(Object.entries(lockedPatches(after)).map(([k, v]) => [k, JSON.stringify({ hash: v.hash, path: v.path })]));
  if (r.status !== 0 || drift.length || !same(expected, nowLocked)) {
    fs.writeFileSync('package.json', pkgText); fs.writeFileSync('pnpm-lock.yaml', lockText);
    if (r.status !== 0) console.error((r.stdout + r.stderr).split('\n').slice(-30).join('\n'));
    if (drift.length) console.error(`the new lockfile changes more than the patches (${drift.length} lines):\n${drift.slice(0, 40).join('\n')}`);
    else if (r.status === 0) console.error('the new lockfile does not declare the patches as expected');
    console.error('dependency patches: package.json and pnpm-lock.yaml left as they were');
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'sync') sync();
  else { console.error('usage: dep-patches.mjs sync'); process.exit(2); }
}
