#!/usr/bin/env node
// The game's title-screen panorama, for the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"): the
// six faces of lock.json client.panorama — Mojang's textures/gui/title/background/panorama_<n>.png of the version the
// client speaks by default, objects of its asset index (resources.download.minecraft.net, each checked by its SHA-1; the
// client jar has only one-pixel stand-ins) —, encoded as WebP (ffmpeg's libwebp, as the server's light covers) into a
// release's app/vanilla-assets/minecraft/textures/gui/title/background/panorama_<n>.webp: 1024 × 1024 faces, 4.7 MB of
// PNG, about 0.5 MB of WebP at the lock's quality (the owner's slowest link: 85 KB/s). Its overlay (panorama_overlay.png)
// is fully transparent since 1.20.5: not taken. The client draws the faces as the game does (minecraft-renderer's
// classic.ts, patched by src-patches/0075-title-menus.patch); players' browsers get them from this server only. install-engine.mjs runs it for
// a release built from sources, dev.sh serve for its dev release (optional there: without them the client draws its own
// older panorama).
//   node tools/minecraft/panorama.mjs --app <a release's app/> [--cache <dir>]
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
/** Where the faces go in a release's app/. */
export const PANORAMA_DIR = 'vanilla-assets/minecraft/textures/gui/title/background';

/**
 * The lock's panorama (`pin`: lock.json client.panorama) written into `app` as WebP faces (new files: a release's files
 * may be hard links, dev.sh serve). Returns { files, release }: the files written, and what release.json says of them.
 */
export function installPanorama(app, { pin, cache = LANG_CACHE, log = console.log } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-panorama-'));
  try {
    if (cache) fs.mkdirSync(cache, { recursive: true });
    const out = path.join(app, PANORAMA_DIR);
    fs.mkdirSync(out, { recursive: true });
    const files = [], faces = {};
    for (const [name, sha1] of Object.entries(pin.objects)) {
      if (!/^panorama_[0-5]\.png$/.test(name) || !/^[0-9a-f]{40}$/.test(sha1)) throw new Error(`lock.json panorama: ${name} ${sha1}?`);
      // (the object: from the cache, else downloaded and checked)
      const kept = cache && path.join(cache, sha1);
      let png = kept && fs.existsSync(kept) && hash('sha1', fs.readFileSync(kept)) === sha1 ? kept : null;
      if (!png) {
        png = path.join(scratch, `${sha1}.png`);
        execFileSync('curl', ['-sfL', '--max-time', '300', '-o', png, `https://resources.download.minecraft.net/${sha1.slice(0, 2)}/${sha1}`], { stdio: 'inherit' });
        const got = hash('sha1', fs.readFileSync(png));
        if (got !== sha1) throw new Error(`${name}: SHA-1 ${got}, the lock says ${sha1}`);
        if (kept) { fs.copyFileSync(png, `${kept}.tmp-${process.pid}`); fs.renameSync(`${kept}.tmp-${process.pid}`, kept); }
      }
      // (WebP, written beside then renamed: a whole file or none)
      const webp = path.join(out, name.replace(/\.png$/, '.webp')), tmp = path.join(scratch, path.basename(webp));
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-y', '-i', png, '-c:v', 'libwebp', '-quality', String(pin.webpQuality), '-compression_level', '6', '-f', 'webp', tmp], { stdio: 'inherit' });
      fs.copyFileSync(tmp, `${webp}.tmp-${process.pid}`); fs.renameSync(`${webp}.tmp-${process.pid}`, webp);
      files.push(webp);
      faces[path.basename(webp)] = { from: sha1, sha256: hash('sha256', fs.readFileSync(webp)), bytes: fs.statSync(webp).size };
    }
    const bytes = Object.values(faces).reduce((n, f) => n + f.bytes, 0);
    log(`panorama: ${files.length} faces of ${pin.version} in ${out} (WebP quality ${pin.webpQuality}, ${(bytes / 1024).toFixed(0)} KiB)`);
    return { files, release: { version: pin.version, webpQuality: pin.webpQuality, faces } };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (!arg('--app')) { console.error('usage: panorama.mjs --app <app folder> [--cache <dir>]'); process.exit(2); }
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8')).client;
  installPanorama(path.resolve(arg('--app')), { pin: lock.panorama, cache: arg('--cache') ?? LANG_CACHE });
}
