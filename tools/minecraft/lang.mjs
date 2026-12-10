#!/usr/bin/env node
// The game's own texts in the player's language, for the Minecraft ports' web client (docs/browser-ports.md, "Minecraft
// ports"): Mojang's lang/<locale>.json, put in a release as app/lang/<locale>.json when it is installed
// (install-engine.mjs; dev.sh serve for a dev build) — players' browsers get it from Orthros, never from another site.
// The client (src-patches/0009-french-game-data.patch: src/gameLanguage.ts) lays the player's language over its English
// (minecraft-data's en_us): every translatable text the server sends, and the names of items, blocks, entities, effects,
// enchantments and biomes.
// For each locale of lock.json `languages`:
// - the file of each pinned game version — the client's (26.1: its data) then the servers' (26.3), the later over the
//   earlier —, followed from the version's JSON (piston-meta, pinned by its SHA-1) to its asset index (SHA-1) to the
//   object (resources.download.minecraft.net, its SHA-1 the lock's), each checked;
// - the texts ViaBackwards (on the servers) turns into English for the client, older than the server: a key of a
//   version between them (lock.json viaBackwards.sections: 26.2, 26.3) becomes its English text (translation-mappings.json
//   of its plugin jar, pinned by version and SHA-256), so that English text is mapped to the locale's text of the key;
//   and its names of those versions' items, `vb.item.<id>` (a translate with an English fallback), to the locale's
//   name of that item. (A client of an older version offered keeps them English, as that version of the game would.)
// The release's config.json then lists the languages it has (supportedLanguages: the client's Options > Language, and
// the page language's locale — client-patch.js).
//   node tools/minecraft/lang.mjs --app <a release's app/> [--viabackwards-jar <jar>] [--cache <dir>]
// --viabackwards-jar: the plugin jar the servers run (else the lock's release, from the cache or downloaded); --cache:
// downloads kept there by their digests, checked at each use (default LANG_CACHE, shared by build.sh's installs and
// dev.sh serve — scratch: a reboot empties it, the next run downloads again).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** Where the downloads are kept by default (the Minecraft builds' scratch). */
export const LANG_CACHE = '/tmp/orthros-scratch/mcbuild/cache/lang';
const hash = (algo, bytes) => crypto.createHash(algo).update(bytes).digest('hex');
/** A file written whole or not at all, as a new file (a release's files may be hard links: dev.sh serve). */
const writeNew = (file, bytes) => { const tmp = `${file}.tmp-${process.pid}`; fs.writeFileSync(tmp, bytes); fs.renameSync(tmp, file); };

/**
 * The table of a locale: its files (game versions, the later over the earlier), then for ViaBackwards' rewritten texts
 * (`via`: translation-mappings.json — { <version>: { <key>: <English text> } }, the newest version first): each English
 * text of a key the locale has → the locale's text (an English text that is a key itself is left: the client looks it up
 * as one), and `vb.item.<id>` → the locale's name of item <id> (its item key, else its block key). The locale's own keys
 * always win.
 */
export function buildTable(files, via = null) {
  const table = Object.assign({}, ...files);
  const extra = {};
  for (const section of Object.values(via ?? {})) {
    for (const [key, english] of Object.entries(section ?? {})) {
      if (typeof table[key] !== 'string' || typeof english !== 'string') continue;
      if (!(english in table) && !(english in extra)) extra[english] = table[key];
      const item = /^(?:item|block)\.minecraft\.([a-z0-9_]+)$/.exec(key);
      if (item) extra[`vb.item.${item[1]}`] ??= table[`item.minecraft.${item[1]}`] ?? table[`block.minecraft.${item[1]}`];
    }
  }
  return { ...extra, ...table };
}

/** A language's name as the game's language list shows it: 'Français (France)'. */
export const languageName = (table) => (table['language.region'] ? `${table['language.name']} (${table['language.region']})` : table['language.name']);

/**
 * The languages of lock.json `languages` (`langLock`) written into `app` (a release's app/): app/lang/<locale>.json each,
 * and config.json's supportedLanguages ('<locale> - <name>', the built-in English first). Returns { files, release }:
 * the files written, and what release.json says of them.
 */
export function installLanguages(app, { langLock, viaBackwardsJar = null, cache = null, log = console.log } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-lang-'));
  try {
    if (cache) fs.mkdirSync(cache, { recursive: true });
    /** A download whose SHA-1 is known: from the cache, else fetched and checked. */
    const pinned = (url, sha1) => {
      const kept = cache && path.join(cache, sha1);
      if (kept && fs.existsSync(kept)) { const b = fs.readFileSync(kept); if (hash('sha1', b) === sha1) return b; }
      const file = path.join(scratch, sha1);
      execFileSync('curl', ['-sfL', '--max-time', '300', '-o', file, url], { stdio: 'inherit' });
      const b = fs.readFileSync(file), got = hash('sha1', b);
      if (got !== sha1) throw new Error(`${url}: SHA-1 ${got}, the lock says ${sha1}`);
      if (kept) writeNew(kept, b);
      return b;
    };
    const indexes = new Map();
    /** A game version's asset index, from its version JSON (both pinned). */
    const assetIndex = (version) => {
      if (!indexes.has(version)) {
        const v = langLock.versions[version];
        const json = JSON.parse(pinned(v.url, v.sha1));
        if (json.assetIndex?.sha1 !== v.assetIndex) throw new Error(`${version}: its asset index is ${json.assetIndex?.sha1}, the lock says ${v.assetIndex}`);
        indexes.set(version, JSON.parse(pinned(json.assetIndex.url, v.assetIndex)).objects);
      }
      return indexes.get(version);
    };
    // (ViaBackwards' English texts of keys newer than the client: from its jar, read with bsdtar into an empty folder)
    const vb = langLock.viaBackwards;
    let via = null;
    if (vb) {
      // (the jar given, else the lock's release: from the cache — by its SHA-256 — or downloaded)
      const kept = cache && path.join(cache, vb.sha256);
      let jar = viaBackwardsJar ? path.resolve(viaBackwardsJar) : kept && fs.existsSync(kept) && hash('sha256', fs.readFileSync(kept)) === vb.sha256 ? kept : null;
      if (!jar) {
        jar = path.join(scratch, 'viabackwards.jar');
        execFileSync('curl', ['-sfL', '--max-time', '300', '-o', jar, vb.source], { stdio: 'inherit' });
        if (kept && hash('sha256', fs.readFileSync(jar)) === vb.sha256) writeNew(kept, fs.readFileSync(jar));
      }
      const jarSha = hash('sha256', fs.readFileSync(jar));
      // (the servers' jar kept too: a later run has it without them)
      if (kept && jar !== kept && jarSha === vb.sha256 && !fs.existsSync(kept)) writeNew(kept, fs.readFileSync(jar));
      if (jarSha !== vb.sha256) log(`${jar}: SHA-256 ${jarSha}, not the lock's ViaBackwards ${vb.version} jar (its translations are checked)`);
      const out = path.join(scratch, 'viabackwards'); fs.mkdirSync(out);
      execFileSync('bsdtar', ['-xf', jar, '-C', out, vb.translations]);
      const bytes = fs.readFileSync(path.join(out, vb.translations)), got = hash('sha256', bytes);
      if (got !== vb.translationsSha256) throw new Error(`${vb.translations} of ${jar}: SHA-256 ${got}, the lock says ${vb.translationsSha256} (ViaBackwards ${vb.version})`);
      // (the versions between the client's and the servers': what ViaBackwards rewrites for the client — an older
      // client's own texts stay as the game of that version shows them)
      const all = JSON.parse(bytes);
      via = Object.fromEntries(vb.sections.map((s) => { if (!all[s]) throw new Error(`ViaBackwards ${vb.version} has no translations of ${s}`); return [s, all[s]]; }));
    }
    const dir = path.join(app, 'lang'); fs.mkdirSync(dir, { recursive: true });
    const files = [], release = {}, listed = Object.entries(langLock.builtIn ?? {}).map(([code, name]) => `${code} - ${name}`);
    for (const [locale, pins] of Object.entries(langLock.locales)) {
      if (!/^[a-z]{2,3}_[a-z0-9]{2,4}$/.test(locale)) throw new Error(`lock.json languages: ${locale} is not a game locale`);
      const sources = Object.entries(pins).map(([version, pin]) => {
        const object = assetIndex(version)[`minecraft/lang/${locale}.json`];
        if (object?.hash !== pin.sha1) throw new Error(`${version}: minecraft/lang/${locale}.json is ${object?.hash}, the lock says ${pin.sha1}`);
        const bytes = pinned(`https://resources.download.minecraft.net/${pin.sha1.slice(0, 2)}/${pin.sha1}`, pin.sha1);
        if (hash('sha256', bytes) !== pin.sha256) throw new Error(`${locale} ${version}: SHA-256 ${hash('sha256', bytes)}, the lock says ${pin.sha256}`);
        return JSON.parse(bytes);
      });
      const table = buildTable(sources, via), bytes = Buffer.from(JSON.stringify(table));
      const file = path.join(dir, `${locale}.json`);
      writeNew(file, bytes); files.push(file);
      release[locale] = { versions: Object.keys(pins), keys: Object.keys(table).length, sha256: hash('sha256', bytes), ...(via ? { viaBackwards: vb.version } : {}) };
      listed.push(`${locale} - ${languageName(table)}`);
      log(`${file}: ${Object.keys(table).length} texts (${Object.keys(pins).join(', ')}${via ? `, ViaBackwards ${vb.version}` : ''})`);
    }
    // (the client's own config: its Options > Language lists them)
    const configFile = path.join(app, 'config.json');
    let config = {}; try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch { /* none */ }
    config.supportedLanguages = listed;
    writeNew(configFile, JSON.stringify(config, null, 2) + '\n');
    return { files, release };
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const app = arg('--app');
  if (!app || !fs.existsSync(path.join(app, 'index.html'))) { console.error('usage: lang.mjs --app <a release\'s app/> [--viabackwards-jar <jar>] [--cache <dir>]'); process.exit(2); }
  const langLock = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/minecraft/lock.json'), 'utf8')).client.languages;
  installLanguages(path.resolve(app), { langLock, viaBackwardsJar: arg('--viabackwards-jar'), cache: arg('--cache') ?? LANG_CACHE });
}
