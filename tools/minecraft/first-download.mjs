#!/usr/bin/env node
// What a first visit of a Minecraft port downloads (docs/browser-ports.md, "Minecraft ports", "What a first visit
// downloads"): the files index.html loads before the title screen — every player waits for all of them, 85 KB a second on
// a slow link —, then those a join loads before its world shows, each with the bytes it weighs on the wire (its brotli
// copy as an install makes it: brotli-copies.mjs), and what they hold, module by module, from the source maps.
//   node tools/minecraft/first-download.mjs <app dir> [--against <app dir>] [--modules 40] [--cache <dir>]
//     the files and their total; --against: the same of another build (a release: data/engines/<release>/app), the
//     difference, and the modules that came in or grew
//   node tools/minecraft/first-download.mjs <app dir> --check [--cache <dir>]
//     fails over the ceiling lock.json gives (client.firstDownload: KB before the title screen, KB a join adds), naming the
//     largest modules of the page's own code: lib.sh mc_check_dist runs it at each build. The ceiling is raised on purpose
//     only — a feature that the title screen, the server list or a world's first frames do not draw goes behind
//     src/laterCode.ts (a screen: src/react/laterScreen.tsx) or scripts/lateImages.ts in the client instead.
//   node tools/minecraft/first-download.mjs --requests <a.json> [<b.json>]
//     the requests of a real first join, as check.mjs --requests recorded them (in time order; two: what differs)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KB = (bytes) => (bytes / 1024).toFixed(1);

/**
 * What a join at the client's default version loads before its world shows, beside the page's files (names in app/; the
 * player's language, 103 KB of French that an install adds to the release, and the chunks of the block models and of the
 * renderer's older mob models, 161 and 89 KB of the game's data whose names are numbers, apart).
 */
export const JOIN_FILES = [/^mc-data\/0\.[\da-f]+\.json$/, /^mesherWasm\.js$/, /^wasm_mesher_bg\.wasm$/,
  /^static\/image\/(?:blocksAtlasLatest|itemsAtlasLatest|blocksAnimationsAtlas)\.[\w.]+$/];

/** The files index.html loads: its scripts, its style sheets, its preloaded font. */
export const pageFiles = (app) => [...new Set([...fs.readFileSync(path.join(app, 'index.html'), 'utf8')
  .matchAll(/(?:src|href)="(?:\.\/)?(static\/[^"]+\.(?:js|css|ttf|woff2))"/g)].map((m) => m[1]))];

const list = (dir, base = '') => fs.readdirSync(path.join(dir, base), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? (['mc-data', 'static', 'image'].includes(e.name) ? list(dir, path.join(base, e.name)) : []) : [path.join(base, e.name)]));

/** A file's bytes on the wire: its brotli copy, else made here (kept in `cache` by the file's digest). */
async function wire(file, cache) {
  const bytes = fs.readFileSync(file);
  if (!/\.(js|json|css|ttf|wasm)$/.test(file)) return bytes.length;
  if (fs.existsSync(`${file}.br`)) return fs.statSync(`${file}.br`).size;
  const kept = cache && path.join(cache, crypto.createHash('sha256').update(bytes).digest('hex'));
  if (kept && fs.existsSync(kept)) return fs.statSync(kept).size;
  const c = zlib.constants;
  const packed = await promisify(zlib.brotliCompress)(bytes, { params: { [c.BROTLI_PARAM_QUALITY]: 11, [c.BROTLI_PARAM_LGWIN]: 24, [c.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
  if (kept) { fs.mkdirSync(cache, { recursive: true }); fs.writeFileSync(kept, packed); }
  return Math.min(packed.length, bytes.length);
}

/** { page, join }: each [file, bytes on the wire]. */
export async function firstDownload(app, cache = null) {
  const weigh = (files) => Promise.all(files.map(async (f) => [f, await wire(path.join(app, f), cache)]));
  const [page, join] = await Promise.all([weigh(pageFiles(app)), weigh(list(app).filter((f) => JOIN_FILES.some((r) => r.test(f))))]);
  return { page, join };
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const DIGIT = new Int8Array(128).fill(-1); [...BASE64].forEach((c, i) => { DIGIT[c.charCodeAt(0)] = i; });
/** The bytes each source has in the page's scripts (as they are, not compressed), from their source maps. */
export function pageModules(app) {
  const sizes = new Map(), add = (name, n) => sizes.set(name, (sizes.get(name) ?? 0) + n);
  for (const f of pageFiles(app).filter((x) => x.endsWith('.js') && fs.existsSync(path.join(app, `${x}.map`)))) {
    const lines = fs.readFileSync(path.join(app, f), 'utf8').split('\n'), map = JSON.parse(fs.readFileSync(path.join(app, `${f}.map`), 'utf8'));
    const names = map.sources.map((s) => s.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '').replace(/.*node_modules\//, '').replace(/\?.*$/, ''));
    let line = 0, column = 0, source = 0, value = 0, shift = 0, n = 0, from = 0, of = -1;
    const fields = [0, 0, 0, 0, 0];
    // (a stretch of a line belongs to the last mapping before it; what has none — JSON, data addresses — to nobody)
    const until = (end) => { if (end > from) add(of < 0 ? '(data: JSON, images, text)' : names[of], end - from); from = end; };
    const segment = () => { if (n) { column += fields[0]; if (n > 1) source += fields[1]; until(column); of = n > 1 ? source : -1; } n = 0; };
    for (let i = 0; i <= map.mappings.length; i++) {
      const ch = i === map.mappings.length ? 59 : map.mappings.charCodeAt(i);
      if (ch === 44) segment();
      else if (ch === 59) { segment(); until(lines[line]?.length ?? 0); line++; column = 0; from = 0; of = -1; } else {
        const d = DIGIT[ch]; value |= (d & 31) << shift;
        if (d & 32) shift += 5; else { fields[n++] = value & 1 ? -(value >>> 1) : value >>> 1; value = 0; shift = 0; }
      }
    }
  }
  return sizes;
}

const sum = (files) => files.reduce((s, [, n]) => s + n, 0);
const hashless = (f) => f.replace(/\.[\da-f]{8,12}(?=\.)/g, '');

function printRequests(files) {
  const runs = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  for (const r of runs) console.log(`${r.engine}${r.net ? ` at ${r.net} KB/s` : ''}: title screen ${r.title} s, Join ${r.join} s, world shown ${r.shown} s, ${r.requests.length} requests, ${r.requests.reduce((s, q) => s + q.KB, 0).toFixed(0)} KB`);
  const name = (q) => hashless(q.url.replace(/\?.*/, '').replace(/^.*\/app\/[^/]+\//, '').replace(/^\/b\/[^/]+/, ''));
  if (runs.length === 1) {
    for (const q of runs[0].requests.sort((a, b) => a.start - b.start)) console.log(`${q.start.toFixed(2).padStart(7)} ${q.end.toFixed(2).padStart(7)} ${String(q.KB).padStart(8)}  ${name(q)}`);
    return;
  }
  const [a, b] = runs.map((r) => { const m = new Map(); for (const q of r.requests) m.set(name(q), (m.get(name(q)) ?? 0) + q.KB); return m; });
  const rows = [...new Set([...a.keys(), ...b.keys()])].map((k) => [(b.get(k) ?? 0) - (a.get(k) ?? 0), a.get(k), b.get(k), k]).filter(([d]) => Math.abs(d) >= 0.5);
  for (const [d, x, y, k] of rows.sort((p, q) => q[0] - p[0])) console.log(`${(d > 0 ? '+' : '') + d.toFixed(1)} KB`.padStart(12), `${x?.toFixed(1) ?? '-'} -> ${y?.toFixed(1) ?? '-'}`.padStart(18), ` ${k}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (args[0] === '--requests') { printRequests(args.slice(1, 3)); process.exit(0); }
  const [app] = args;
  if (!app || app.startsWith('--')) { console.error('usage: first-download.mjs <app dir> [--against <app dir>] [--modules n] [--check] [--cache <dir>] | --requests <a.json> [<b.json>]'); process.exit(2); }
  const cache = arg('--cache') ?? null, own = await firstDownload(app, cache);
  const page = sum(own.page), join = sum(own.join);
  if (args.includes('--check')) {
    const max = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.firstDownload;
    console.log(`first download: ${KB(page)} KB before the title screen (ceiling ${max.pageKB}), ${KB(join)} KB more before a world shows (ceiling ${max.joinKB})`);
    if (page <= max.pageKB * 1024 && join <= max.joinKB * 1024) process.exit(0);
    console.error('over the ceiling of lock.json client.firstDownload: what the title screen, the server list and a world\'s first frames do not use belongs behind the client\'s src/laterCode.ts (docs/browser-ports.md, "What a first visit downloads").');
    console.error(`node tools/minecraft/first-download.mjs ${app} --against <the last release's app> names the modules that came in.`);
    process.exit(1);
  }
  const other = arg('--against') ? await firstDownload(arg('--against'), cache) : null;
  for (const [what, files, before] of [['before the title screen', own.page, other?.page], ['a join adds', own.join, other?.join]]) {
    console.log(`${what}: ${KB(sum(files))} KB${before ? ` (${KB(sum(before))} before)` : ''}`);
    for (const [f, n] of files.sort((a, b) => b[1] - a[1])) console.log(`${KB(n).padStart(9)}  ${f}`);
  }
  const sizes = pageModules(app), old = arg('--against') ? pageModules(arg('--against')) : null;
  console.log(old ? 'modules that came in or grew, in the page\'s scripts (KB not compressed: about 4 for 1 on the wire), and their size' : 'largest modules of the page\'s scripts (KB not compressed: about 4 for 1 on the wire)');
  const rows = [...sizes].map(([k, n]) => [old ? n - (old.get(k) ?? 0) : n, n, k]).filter(([d]) => d > 256).sort((a, b) => b[0] - a[0]);
  for (const [d, n, k] of rows.slice(0, Number(arg('--modules') ?? 40))) console.log(`${KB(d).padStart(9)} ${old ? KB(n).padStart(8) : ''} ${k}`);
}
