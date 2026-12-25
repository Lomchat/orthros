#!/usr/bin/env node
// The web client's dependency patches (docs/browser-ports.md, "Minecraft ports"): pnpm's own patches of its
// node_modules packages, files `patches/<name>[@<version>].patch` of the client's tree (its authors have three; Orthros'
// come with tools/minecraft/src-patches, as new files of that folder or changes of theirs). What pnpm derives from them
// — package.json's `pnpm.patchedDependencies` and the lockfile's patch hashes — is made here, at each build, from the
// files present: two src-patches that each patch a dependency then never touch the same lines (a lockfile carried by
// each would clash on every package depending on both).
//   node dep-patches.mjs sync                 (in the build container, the client's tree as the current directory:
//                                             build.sh, dev.sh)
//   node dep-patches.mjs open <package> <dir> an editable copy of <package> in .orthros-deps/<dir> (dev.sh dep-patch)
//   node dep-patches.mjs commit <dir>         that copy's whole change as the package's patch file (dev.sh dep-patch)
// sync: every file of patches/ is declared (a new one under pnpm's key for its name: `<name>@<version>`, or `<name>` for
// all its versions; an entry whose file is gone is dropped); two entries that could patch the same package (a name-only
// one beside a versioned one: pnpm would apply one, the other change lost) stop the build. When the lockfile's patch
// hashes differ from the files, pnpm writes it again (`install --lockfile-only`), and nothing else may change: the
// packages and versions it resolves are compared with the reference lockfile (the one found, or $ORTHROS_DEP_LOCK_BASE:
// a dev tree's baseline) — only patch hashes, the patched list and `transitivePeerDependencies` may differ —, else the
// old files are put back and the build stops. The install itself stays `--frozen-lockfile`.
// open: `pnpm patch` gives the published package (--ignore-existing), and the tree's patch of it, if any, is applied to
// the copy here: pnpm's own lookup finds none for a package installed from git (mineflayer, minecraft-protocol,
// prismarine-*: its patch-commit would then write only the new change over the old one).
// commit: `pnpm patch-commit`, its file folded into the package's existing patch file when pnpm names it otherwise (one
// file per package); then pnpm's own package.json and lockfile edits are undone and `sync` makes them, as a build does.
// On any failure the tree's patches/, package.json and lockfile are put back, its node_modules installed again from them.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** pnpm's key for a patch file it named: `@scope__name@1.2.3.patch` → `@scope/name@1.2.3`. */
export const patchKeyOf = (file) => file.replace(/\.patch$/, '').replace(/^@([^_/]+)__/, '@$1/');

/** A patch key's package and version: `@scope/name@1.2.3` → { name: '@scope/name', version: '1.2.3' }; no version: all. */
export function parseKey(key) {
  const at = key.indexOf('@', 1);
  return at < 0 ? { name: key, version: undefined } : { name: key.slice(0, at), version: key.slice(at + 1) };
}
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * The patch entries a tree wants: those package.json declares whose file exists (one entry per file), then every other
 * file of patches/ under its name's key.
 * @param {Record<string, string>} declared @param {string[]} files names in patches/ @param {(f: string) => boolean} exists
 */
export function wantedPatches(declared, files, exists) {
  const wanted = {}, notes = [];
  for (const [key, file] of Object.entries(declared)) {
    if (!exists(file)) notes.push(`dependency patch ${key}: ${file} is gone, its entry dropped`);
    else if (Object.values(wanted).includes(file)) notes.push(`dependency patch ${key}: ${file} is declared already, entry dropped`);
    else wanted[key] = file;
  }
  for (const f of files) if (!Object.values(wanted).includes(`patches/${f}`)) wanted[patchKeyOf(f)] = `patches/${f}`;
  return { wanted, notes };
}

/**
 * Entries that could patch the same installed package: more than one for a name, unless each is for an exact version
 * (a name-only or `*` entry beside a versioned one, or a version range — pnpm applies one, and with
 * allowUnusedPatches false an unused one fails the install). One message per such name.
 * @param {Record<string, string>} wanted
 */
export function overlappingPatches(wanted) {
  const byName = new Map();
  for (const [key, file] of Object.entries(wanted)) {
    const { name } = parseKey(key);
    byName.set(name, [...(byName.get(name) ?? []), { key, file }]);
  }
  return [...byName].filter(([, list]) => list.length > 1 && !list.every(({ key }) => EXACT.test(parseKey(key).version ?? '')))
    .map(([name, list]) => `${name} has several patches that could apply to one version: ${list.map((e) => `${e.key} (${e.file})`).join(', ')} — keep one file`);
}

/** The entry pnpm applies to <name>@<version>: its exact version's, else the one for all its versions. */
export function coveringPatch(wanted, name, version) {
  let all;
  for (const [key, file] of Object.entries(wanted)) {
    const k = parseKey(key);
    if (k.name !== name) continue;
    if (k.version === version) return { key, file };
    if (k.version === undefined || k.version === '*') all = { key, file };
  }
  return all;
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

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const patchFiles = () => (fs.existsSync('patches') ? fs.readdirSync('patches').filter((f) => f.endsWith('.patch')).sort() : []);
const hashes = (entries) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, JSON.stringify({ hash: v.hash, path: v.path })]));
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { stdio: 'inherit', ...opts }).status === 0;
class Refused extends Error {}
/**
 * The branches of git repositories a package.json names (`github:owner/repo#branch`), each with the commit the reference
 * lockfile has of it: pnpm, writing the lockfile again, asks the repository where the branch is now — it had moved, one
 * day, and no patch could be declared any more, nor any client built.
 */
export function pinnedBranches(pkgText, lockText) {
  const pins = new Map();
  for (const [branch, repo, ref] of pkgText.matchAll(/github:([\w.-]+\/[\w.-]+)(?:#([\w./-]+))?/g)) {
    if (/^[0-9a-f]{40}$/.test(ref ?? '')) continue;
    const commits = new Set([...lockText.matchAll(new RegExp(`codeload\\.github\\.com/${repo.replaceAll('.', '\\.')}/tar\\.gz/([0-9a-f]{40})`, 'g'))].map((m) => m[1]));
    if (commits.size === 1) pins.set(branch, `github:${repo}#${[...commits][0]}`);
  }
  // (a name alone — the repository's own branch — may begin another one's)
  const swap = (text, from, to) => text.replace(new RegExp(`${from.replaceAll('.', '\\.')}(?![\\w./#-])`, 'g'), to);
  return {
    pin: (text) => [...pins].reduce((t, [branch, commit]) => swap(t, branch, commit), text),
    unpin: (text) => [...pins].reduce((t, [branch, commit]) => swap(t, commit, branch), text),
  };
}

/** pnpm resolves the dependencies from git repositories with git: the build image has none. */
const needGit = () => { if (spawnSync('git', ['--version']).status !== 0) spawnSync('apk', ['add', '--no-cache', 'git'], { stdio: 'ignore' }); };
const declaredPatches = () => JSON.parse(fs.readFileSync('package.json', 'utf8')).pnpm?.patchedDependencies ?? {};

/** The tree's package.json, lockfile and patches/ as they are, and how to put them back. */
function snapshot() {
  const files = ['package.json', 'pnpm-lock.yaml'].map((f) => [f, fs.readFileSync(f)]);
  const patches = new Map(patchFiles().map((f) => [f, fs.readFileSync(path.join('patches', f))]));
  const manifests = () => { for (const [f, bytes] of files) fs.writeFileSync(f, bytes); };
  return {
    patches,
    manifests,
    all() {
      manifests();
      for (const f of patchFiles()) if (!patches.has(f)) fs.rmSync(path.join('patches', f));
      for (const [f, bytes] of patches) fs.writeFileSync(path.join('patches', f), bytes);
    },
  };
}

function sync() {
  const pkgText = fs.readFileSync('package.json', 'utf8'), lockText = fs.readFileSync('pnpm-lock.yaml', 'utf8');
  const reference = process.env.ORTHROS_DEP_LOCK_BASE ? fs.readFileSync(process.env.ORTHROS_DEP_LOCK_BASE, 'utf8') : lockText;
  const pkg = JSON.parse(pkgText), declared = pkg.pnpm?.patchedDependencies ?? {};
  const { wanted, notes } = wantedPatches(declared, patchFiles(), (f) => fs.existsSync(f));
  for (const n of notes) console.log(n);
  const overlaps = overlappingPatches(wanted);
  if (overlaps.length) throw new Refused(`dependency patches: ${overlaps.join('; ')}`);
  if (!same(wanted, declared)) {
    pkg.pnpm = { ...pkg.pnpm, patchedDependencies: wanted };
    fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
  }
  const expected = Object.fromEntries(Object.entries(wanted).map(([k, file]) => [k, JSON.stringify({ hash: sha256(file), path: file })]));
  const names = Object.keys(wanted).sort().join(', ');
  const refuse = (why) => { fs.writeFileSync('package.json', pkgText); fs.writeFileSync('pnpm-lock.yaml', lockText); throw new Refused(`${why}\ndependency patches: package.json and pnpm-lock.yaml left as they were`); };
  const drifted = (text) => {
    const drift = lockfileDrift(reference, text);
    return drift.length ? `the lockfile resolves other packages than ${process.env.ORTHROS_DEP_LOCK_BASE ? "the tree's baseline" : 'before'} (${drift.length} lines):\n${drift.slice(0, 40).join('\n')}` : '';
  };
  if (same(expected, hashes(lockedPatches(lockText)))) {
    const why = drifted(lockText);
    if (why) refuse(why);
    console.log(`dependency patches (${names}): lockfile up to date`);
    return;
  }
  needGit();
  console.log(`dependency patches (${names}): the lockfile written again by pnpm`);
  const declaredText = fs.readFileSync('package.json', 'utf8'), pins = pinnedBranches(declaredText, reference);
  fs.writeFileSync('package.json', pins.pin(declaredText));
  fs.writeFileSync('pnpm-lock.yaml', pins.pin(lockText));
  const r = spawnSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile'], { encoding: 'utf8' });
  if (r.status !== 0) refuse((r.stdout + r.stderr).split('\n').slice(-30).join('\n'));
  fs.writeFileSync('package.json', declaredText);
  const after = pins.unpin(fs.readFileSync('pnpm-lock.yaml', 'utf8')), why = drifted(after);
  fs.writeFileSync('pnpm-lock.yaml', after);
  if (why) refuse(why);
  if (!same(expected, hashes(lockedPatches(after)))) refuse('the new lockfile does not declare the patches as expected');
}

/** The copy's own state, beside it: which package, and the tree's patch applied to it. */
const stateOf = (dir) => path.join('.orthros-deps', `${dir}.orthros.json`);

function open(pkgArg, dir) {
  const edit = path.resolve('.orthros-deps', dir);
  const { wanted } = wantedPatches(declaredPatches(), patchFiles(), (f) => fs.existsSync(f));
  const overlaps = overlappingPatches(wanted);
  if (overlaps.length) throw new Refused(`dependency patches: ${overlaps.join('; ')}`);
  needGit();
  // (the published package: the tree's patch is applied below, the same way for every package)
  if (!run('pnpm', ['patch', pkgArg, '--edit-dir', edit, '--ignore-existing'], { stdio: ['ignore', 'inherit', 'inherit'] })) throw new Refused(`pnpm patch ${pkgArg} failed`);
  const { name, version } = JSON.parse(fs.readFileSync(path.join(edit, 'package.json'), 'utf8'));
  const base = coveringPatch(wanted, name, version);
  if (base) {
    // (git apply outside any repository: the client's tree is one, its .git must not be found from the copy)
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(edit) };
    if (!run('git', ['apply', '--whitespace=nowarn', path.resolve(base.file)], { cwd: edit, env })) {
      fs.rmSync(edit, { recursive: true, force: true });
      throw new Refused(`${base.file} (the tree's patch of ${name}) does not apply to ${name}@${version} as published`);
    }
    console.log(`dependency patch ${base.key}: ${base.file} applied to the copy (commit writes the whole change of ${name} there)`);
  }
  fs.writeFileSync(stateOf(dir), JSON.stringify({ package: pkgArg, name, version, base: base?.file ?? null }, null, 2) + '\n');
  console.log(`editable copy of ${name}@${version}: .orthros-deps/${dir}`);
}

function commit(dir) {
  const edit = path.resolve('.orthros-deps', dir);
  if (!fs.existsSync(stateOf(dir))) throw new Refused(`no state for .orthros-deps/${dir}: open it with dev.sh dep-patch first`);
  const state = JSON.parse(fs.readFileSync(stateOf(dir), 'utf8'));
  const before = snapshot();
  try {
    needGit();
    // (patch-commit writes the file, declares it and installs: that install may fail — e.g. its new `<name>@<version>`
    // key beside the tree's `<name>` one leaves that one unused — and is undone below anyway)
    const committed = run('pnpm', ['patch-commit', edit]);
    const written = patchFiles().filter((f) => !before.patches.has(f) || !before.patches.get(f).equals(fs.readFileSync(path.join('patches', f))));
    if (written.length > 1) throw new Refused(`pnpm patch-commit changed several files: ${written.join(', ')}`);
    const file = written.length ? `patches/${written[0]}` : null;
    if (!file && !committed) throw new Refused('pnpm patch-commit failed');
    if (!committed) console.log("(pnpm's own install after patch-commit failed: the patch is declared and installed again below)");
    if (!file) console.log(`dependency patch of ${state.name}: no change`);
    else if (state.base && file !== state.base) {
      // (the copy had the old patch in it: the new file holds both changes, under the old file's name)
      fs.writeFileSync(state.base, fs.readFileSync(file)); fs.rmSync(file);
      console.log(`dependency patch of ${state.name}: written to ${state.base} (pnpm named it ${file})`);
    } else console.log(`dependency patch of ${state.name}: ${file}`);
    // (pnpm's own declaration and relock undone: derived from the files as in a build)
    before.manifests();
    sync();
  } catch (e) {
    before.all();
    console.error(e instanceof Refused ? e.message : e);
    console.error("dependency patches: patches/, package.json and pnpm-lock.yaml put back; node_modules installed again from them");
    run('pnpm', ['install', '--frozen-lockfile']);
    throw new Refused(`dev.sh dep-patch ${state.package} commit failed (the copy .orthros-deps/${dir} is kept)`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    if (cmd === 'sync') sync();
    else if (cmd === 'open' && rest.length === 2) open(rest[0], rest[1]);
    else if (cmd === 'commit' && rest.length === 1) commit(rest[0]);
    else { console.error('usage: dep-patches.mjs sync | open <package> <dir> | commit <dir>'); process.exit(2); }
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    console.error(e.message);
    process.exit(1);
  }
}
