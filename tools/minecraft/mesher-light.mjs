#!/usr/bin/env node
// The light levels of the renderer's WebAssembly mesher made the game's (docs/browser-ports.md, "Minecraft ports", Light).
// Its Rust code (minecraft-renderer wasm-mesher/src/lighting.rs, brighten_light_nibble) lifts every light sample it reads by
// 2 — min(15, level + 2) — before smooth lighting averages them: levels 13 and 14 came out as 15, so faces next to a torch
// were white where the game has them slightly warm, and the shaders could only take the 2 back below 13. That lift is 8
// `f32.const 2.0` in one function of the compiled module (the 4 additions, and the lifted 0 the compiler folded for light
// outside the data); this makes each of them 0.0 — the same instruction length, so nothing else moves — and the mesher
// gives the true levels, smoothing unchanged. The module is not rebuilt (that needs the renderer's wasm-pack build): its
// pinned binary (lock.json client.renderer.wasmMesher, by SHA-256 before and after) is patched where renderer-workers.mjs
// puts the client's dist/ together, then checked by meshing a probe: every level 0-15 of both channels must come out as it
// went in, smooth lighting or not, and light outside the world as 0 (block) and the sky's value.
//   node mesher-light.mjs <wasm file> <wasm_mesher.js>     patch the file in place, then check it
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const F32_CONST = 0x43;
const LIFT = [0x00, 0x00, 0x00, 0x40]; // 2.0f, little-endian
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The pinned module's lift taken out: a copy of `bytes`, or an error saying what does not match the pin. */
export function unliftMesherWasm(bytes, pin) {
  const got = sha256(bytes);
  if (got === pin.unliftedSha256) return Buffer.from(bytes);
  if (got !== pin.sha256) throw new Error(`the mesher's WebAssembly is ${got}, the pin is ${pin.sha256}: its light lift sites (lock.json client.renderer.wasmMesher) must be found again for this binary`);
  const out = Buffer.from(bytes);
  for (const site of pin.liftSites) {
    if (out[site] !== F32_CONST || LIFT.some((b, i) => out[site + 1 + i] !== b)) throw new Error(`no f32.const 2.0 at ${site}`);
    out[site + 4] = 0x00;
  }
  const made = sha256(out);
  if (made !== pin.unliftedSha256) throw new Error(`the unlifted mesher is ${made}, the pin says ${pin.unliftedSha256}`);
  return out;
}

/**
 * Meshes a probe with the module: a block lit from above by every block light level 0-15 (the sky's 15 - level), its top face
 * smooth-lit and not, and a block at the top of the world (its light from outside the data). Throws on a level that does not
 * come out as it went in.
 */
export async function checkMesherLight(bytes, glueFile) {
  const glue = await import(pathToFileURL(path.resolve(glueFile)).href);
  glue.initSync({ module: bytes });
  const size = 16 * 16 * 16;
  const index = (x, y, z) => x + z * 16 + y * 256;
  const none = new Uint16Array(0);
  const mesh = (blocks, block, sky, smooth) =>
    glue.generate_geometry(0, 0, 0, 16, 0, 16, 0, blocks, block, sky, new Uint8Array(size), none, none, none, none, none, true, smooth, 15);
  const topFace = (out, x, y, z) => {
    const b = out.blocks.find((e) => e.position[0] === x && e.position[1] === y && e.position[2] === z);
    // (faces in the order up, down, east, west, south, north: the top one is the first of the visible)
    if (!b || !(b.visible_faces & 1)) throw new Error(`the probe's block ${x},${y},${z} has no top face`);
    return { block: b.block_light_data[0], sky: b.sky_light_data[0], packed: b.light_combined[0] };
  };
  const blocks = new Uint16Array(size);
  blocks[index(8, 8, 8)] = 1;
  blocks[index(4, 15, 4)] = 1;
  const expect = (what, face, block, sky) => {
    for (let i = 0; i < 4; i++) {
      const ok = Math.abs(face.block[i] - block / 15) < 1e-6 && Math.abs(face.sky[i] - sky / 15) < 1e-6 && face.packed[i] === ((sky << 4) | block);
      if (!ok) throw new Error(`${what}: block ${block}, sky ${sky} came out as ${face.block[i] * 15}, ${face.sky[i] * 15} (${face.packed[i]})`);
    }
  };
  for (const smooth of [true, false]) {
    for (let level = 0; level < 16; level++) {
      const block = new Uint8Array(size);
      const sky = new Uint8Array(size);
      for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
        block[index(x, 9, z)] = level;
        sky[index(x, 9, z)] = 15 - level;
      }
      const out = mesh(blocks, block, sky, smooth);
      expect(`smooth ${smooth}, level ${level}`, topFace(out, 8, 8, 8), level, 15 - level);
      expect(`smooth ${smooth}, above the world`, topFace(out, 4, 15, 4), 0, 15);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, glueFile] = process.argv.slice(2);
  if (!file || !glueFile) {
    console.error('usage: node mesher-light.mjs <wasm file> <wasm_mesher.js>');
    process.exit(2);
  }
  const pin = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.renderer.wasmMesher;
  try {
    const out = unliftMesherWasm(fs.readFileSync(file), pin);
    await checkMesherLight(out, glueFile);
    // (a new file: dist/ may be hard-linked into a served engines folder — dev.sh serve)
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, out);
    console.log(`mesher light: ${path.basename(file)} unlifted (levels 0-15 checked)`);
  } catch (err) {
    console.error(`mesher light: ${err.message}`);
    process.exit(1);
  }
}
