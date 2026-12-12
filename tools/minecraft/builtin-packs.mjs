#!/usr/bin/env node
// The game's built-in resource packs, for the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"): the
// optional packs the game's client offers besides its own (ClientPackSource: Programmer Art, programmer_art; High
// Contrast, high_contrast), objects of the version's asset index (minecraft/resourcepacks/<id>.zip, each checked by its
// SHA-1: lock.json client.builtInPacks), put as they are in a release's app/vanilla-assets/resourcepacks/ with each one's
// icon (its pack.png) and index.json — each pack's id, file, SHA-1, size, icon and its pack.mcmeta's `pack` (description,
// formats) —, so that the client lists them without reading a zip and fetches a zip only when the player selects it
// (src-patches: src/resourcePack.ts). Read with bsdtar into a new, empty folder; nothing in them is run. install-engine.mjs
// runs it for a release built from sources, dev.sh serve for its dev release (optional there: without it, no built-in
// packs listed). Players' browsers get them from this server only.
//   node tools/minecraft/builtin-packs.mjs --app <a release's app/> [--cache <dir>]
// --cache: downloads kept there by their SHA-1, checked at each use (default lang.mjs LANG_CACHE, Mojang's objects of
// the builds' installs).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANG_CACHE } from './lang.mjs';

const hash = (algo, bytes) => crypto.createHash(algo).update(bytes).digest('hex');
/** Where the packs go in a release's app/. */
export const BUILT_IN_PACKS_DIR = 'vanilla-assets/resourcepacks';

/** A file written whole or not at all (a release's files may be hard links: dev.sh serve — a new file, renamed in). */
const writeNew = (file, bytes) => { fs.writeFileSync(`${file}.tmp-${process.pid}`, bytes); fs.renameSync(`${file}.tmp-${process.pid}`, file); };

/**
 * The lock's built-in packs (`pin`: lock.json client.builtInPacks) written into `app`. Returns { files, release }: the
 * files written, and what release.json says of them.
 */
export function installBuiltInPacks(app, { pin, cache = LANG_CACHE, log = console.log } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-builtin-packs-'));
  try {
    if (cache) fs.mkdirSync(cache, { recursive: true });
    const out = path.join(app, BUILT_IN_PACKS_DIR);
    fs.mkdirSync(out, { recursive: true });
    const files = [], packs = [];
    for (const [object, sha1] of Object.entries(pin.objects)) {
      const id = /^minecraft\/resourcepacks\/([a-z_]+)\.zip$/.exec(object)?.[1];
      if (!id || !/^[0-9a-f]{40}$/.test(sha1)) throw new Error(`lock.json builtInPacks: ${object} ${sha1}?`);
      // (the object: from the cache, else downloaded and checked)
      const kept = cache && path.join(cache, sha1);
      let zip = kept && fs.existsSync(kept) && hash('sha1', fs.readFileSync(kept)) === sha1 ? kept : null;
      if (!zip) {
        zip = path.join(scratch, `${sha1}.zip`);
        execFileSync('curl', ['-sfL', '--max-time', '300', '-o', zip, `https://resources.download.minecraft.net/${sha1.slice(0, 2)}/${sha1}`], { stdio: 'inherit' });
        const got = hash('sha1', fs.readFileSync(zip));
        if (got !== sha1) throw new Error(`${object}: SHA-1 ${got}, the lock says ${sha1}`);
        if (kept) { fs.copyFileSync(zip, `${kept}.tmp-${process.pid}`); fs.renameSync(`${kept}.tmp-${process.pid}`, kept); }
      }
      // (its pack.mcmeta and pack.png, read into a folder of their own)
      const into = fs.mkdtempSync(path.join(scratch, `${id}-`));
      execFileSync('bsdtar', ['-xf', zip, '-C', into, 'pack.mcmeta', 'pack.png'], { stdio: 'inherit' });
      for (const f of ['pack.mcmeta', 'pack.png']) if (!fs.lstatSync(path.join(into, f)).isFile()) throw new Error(`${object}: ${f} is not a file`);
      const mcmeta = JSON.parse(fs.readFileSync(path.join(into, 'pack.mcmeta'), 'utf8').replace(/^﻿/, ''));
      if (!mcmeta?.pack || typeof mcmeta.pack !== 'object') throw new Error(`${object}: no pack in its pack.mcmeta`);
      const bytes = fs.readFileSync(zip);
      writeNew(path.join(out, `${id}.zip`), bytes);
      writeNew(path.join(out, `${id}.png`), fs.readFileSync(path.join(into, 'pack.png')));
      files.push(path.join(out, `${id}.zip`), path.join(out, `${id}.png`));
      packs.push({ id, file: `${id}.zip`, sha1, size: bytes.length, icon: `${id}.png`, pack: mcmeta.pack });
    }
    writeNew(path.join(out, 'index.json'), JSON.stringify({ version: pin.version, packs }, null, 2) + '\n');
    files.push(path.join(out, 'index.json'));
    const bytes = packs.reduce((n, p) => n + p.size, 0);
    log(`built-in packs: ${packs.map((p) => p.id).join(', ')} of ${pin.version} in ${out} (${(bytes / 1024).toFixed(0)} KiB)`);
    return { files, release: { version: pin.version, packs: Object.fromEntries(packs.map((p) => [p.id, { sha1: p.sha1, size: p.size }])) } };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (!arg('--app')) { console.error('usage: builtin-packs.mjs --app <app folder> [--cache <dir>]'); process.exit(2); }
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8')).client;
  installBuiltInPacks(path.resolve(arg('--app')), { pin: lock.builtInPacks, cache: arg('--cache') ?? LANG_CACHE });
}
