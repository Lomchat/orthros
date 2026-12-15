#!/usr/bin/env node
// The brotli copies of a Minecraft web client release (docs/browser-ports.md, "Minecraft ports"): beside each file of
// app/ that compresses — scripts, styles, pages, JSON (the game data, the languages), WebAssembly, text, fonts and the
// single player's game data (`.gamedata`, `.zip`) —, `<file>.br`, which the server sends to the browsers that take it
// (server.js sendEngineFile). Made by install-engine.mjs for a release, and by dev.sh serve for a dev one, so a
// development measurement on a slow link sees the bytes players get. A file under 1 KB, a map (`.map`: never asked for
// by a player) or one brotli does not shrink by a tenth keeps none. The window is the format's largest (16 MB; 4 by
// default): the page's main scripts and the game data are longer than 4 MB.
//   node tools/minecraft/brotli-copies.mjs <app dir> [--cache <dir>]
// --cache: copies already made kept there by the SHA-256 of their file (dev.sh: a rebuild compresses only what changed).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

/** The files that get a copy (by name). */
export const COMPRESSIBLE = /\.(js|mjs|json|html|css|wasm|svg|txt|ttf|otf|gamedata|zip)$/;
const brotli = promisify(zlib.brotliCompress);

/**
 * Writes `<file>.br` beside each compressible file of `files` (paths), at most 4 at once (zlib's thread pool); with
 * `cache` (a folder), a copy made before for the same bytes is taken from there. Returns { raw, br } (bytes) of the
 * files that got one.
 */
export async function brotliCopies(files, { cache = null } = {}) {
  if (cache) fs.mkdirSync(cache, { recursive: true });
  let raw = 0, br = 0;
  const todo = files.filter((f) => COMPRESSIBLE.test(f) && !f.endsWith('.map'));
  const one = async (f) => {
    const bytes = fs.readFileSync(f); if (bytes.length < 1024) return;
    const kept = cache && path.join(cache, crypto.createHash('sha256').update(bytes).digest('hex'));
    let packed = kept && fs.existsSync(kept) ? fs.readFileSync(kept) : null;
    if (!packed) {
      packed = await brotli(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
      if (kept) fs.writeFileSync(kept, packed);
    }
    // (a new file — never written through a hard link of the build's dist/ —, newer than its source: the server takes it)
    if (packed.length < bytes.length * 0.9) { fs.rmSync(f + '.br', { force: true }); fs.writeFileSync(f + '.br', packed); raw += bytes.length; br += packed.length; }
  };
  for (let i = 0; i < todo.length; i += 4) await Promise.all(todo.slice(i, i + 4).map(one));
  return { raw, br };
}

/** Every plain file under `dir`. */
export function filesUnder(dir) {
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); } };
  walk(dir);
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const [app] = args;
  if (!app || app.startsWith('--')) { console.error('usage: brotli-copies.mjs <app dir> [--cache <dir>]'); process.exit(2); }
  const files = filesUnder(path.resolve(app)).filter((f) => !f.endsWith('.br'));
  const { raw, br } = await brotliCopies(files, { cache: arg('--cache') ?? null });
  console.log(`${app}: brotli copies ${(raw / 1e6).toFixed(1)} MB → ${(br / 1e6).toFixed(1)} MB`);
}
