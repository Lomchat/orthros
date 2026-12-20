#!/usr/bin/env node
// The renderer's worker bundles in a web client build (docs/browser-ports.md, "Minecraft ports"), from its patched
// sources. The client's code imports minecraft-renderer's src/ (a patch of it reaches the page), but its build copies the
// workers prebuilt from the package's dist/ (mesher.js, mesherWasm.js, lightOwnerWorker.js, threeWorker.js): a patch of
// the renderer would never reach the world's meshing. So, after `pnpm build`, when the renderer is patched
// (package.json's pnpm.patchedDependencies) or ORTHROS_MC_RENDERER_WORKERS=rebuild, they are built again from the
// installed package's src/ by the renderer's own build scripts of its pinned release, with its tsconfig.json at the
// build's root as in its repository (lock.json `renderer` workerBuildFiles, put in generated/renderer-scripts/ by
// tools/minecraft/lib.sh, each checked by its SHA-256; the npm package has no tsconfig.json, and without it esbuild
// leaves out strict mode and the ES2022 class-field semantics the prebuilt bundles have), and copied over the prebuilt
// ones in dist/. Nothing is written in node_modules (hard links into the shared pnpm store): the scripts run from
// generated/renderer-build/, with a copy of the package's src/ (outside node_modules: there esbuild prefers a `.json`
// to a `.ts` of the same name, and src/three/entity/armorModels has both), a node_modules/ that is the package's own
// (its dependencies as pnpm linked them, so each import resolves as in the client's bundle, then the client's), and a
// dist/ for the output. The bundles then hold the client's versions of a few libraries where the renderer's own
// lockfile had others, the same ones the client's main-thread code runs with (docs/browser-ports.md: one three.js —
// the client's override — where the prebuilt threeWorker.js has a second one, r156 for skinview3d, so 3.7 MB against
// 4.2 MB; prismarine-block once, prismarine-chat 1.13, -nbt 2.8, protodef 1.18 in mesher.js, 872 KB against 877 KB).
//   node renderer-workers.mjs        (in the build container, the client's tree as the current directory)
// The WebAssembly mesher's binary (src/wasm-mesher/runtime-build, from Rust) is not rebuilt: a change there needs the
// renderer's wasm-pack build, which this does not do. Its copy in dist/ has its light lift taken out (mesher-light.mjs:
// the patched renderer's shaders read its light levels as the game's), checked by meshing a probe.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkMesherLight, unliftMesherWasm } from './mesher-light.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const lock = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.renderer;
/** The bundles the client's dist/ takes from the renderer (scripts/copyMesherWorkers.ts, bundlePrepare.ts). */
const BUNDLES = ['mesher.js', 'mesher.js.map', 'mesherWasm.js', 'lightOwnerWorker.js', 'lightOwnerWorker.js.map', 'threeWorker.js'];

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const patched = Object.keys(pkg.pnpm?.patchedDependencies ?? {}).some((k) => k === lock.package || k.startsWith(`${lock.package}@`));
if (!patched && process.env.ORTHROS_MC_RENDERER_WORKERS !== 'rebuild') {
  console.log(`renderer workers: ${lock.package} not patched, its prebuilt bundles kept`);
  process.exit(0);
}
const fail = (why) => { console.error(`renderer workers: ${why}`); process.exit(1); };
const installed = fs.realpathSync(path.join('node_modules', lock.package));
const version = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version;
if (version !== lock.version) fail(`${lock.package} ${version} installed, lock.json's build scripts are those of ${lock.version}`);
const pinned = path.resolve('generated/renderer-scripts');
for (const f of ['tsconfig.json', 'scripts/buildMesherWorker.mjs', 'scripts/buildThreeWorker.mjs']) {
  if (!fs.existsSync(path.join(pinned, f))) fail(`no ${pinned}/${f}: tools/minecraft/build.sh and dev.sh put the pinned build files there`);
}

const stage = path.resolve('generated/renderer-build');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'dist'), { recursive: true });
// (the build scripts in scripts/, tsconfig.json at the root: the release's layout)
fs.cpSync(pinned, stage, { recursive: true });
fs.cpSync(path.join(installed, 'src'), path.join(stage, 'src'), { recursive: true });
// (the game's entity models and keyframe animations the renderer's patch imports, made at the build — lib.sh
// mc_entity_models —, not part of the patch: in their place in the sources, as the client's bundler puts them —
// rsbuildSharedConfig.ts)
const entityModels = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client.entityModels;
for (const made of [entityModels?.output, entityModels?.later, entityModels?.animations]) {
  if (made && fs.existsSync(made.file)) fs.copyFileSync(made.file, path.join(stage, made.rendererFile));
}
// What the meshers' bundles carried for nothing — every first join downloads the WebAssembly one's before its world:
// - the block models (mc-assets' blockStatesModels.json, 3.7 MB, 165 KB on the wire): the page sends them to the worker
//   (mesherData: they are the packs' too), which makes its block provider of those before it meshes anything; the
//   bundled ones are what render-from-wasm.ts falls back to without it, in the renderer's unit tests;
// - protodef's schema validator, as the page's own build (the client's src/shims/protodefValidator.js, why there).
const empty = path.join(stage, 'empty.json');
fs.writeFileSync(empty, '{}');
const alias = { 'mc-assets/dist/blockStatesModels.json': empty };
const validator = path.resolve('src/shims/protodefValidator.js');
if (fs.existsSync(validator)) alias['protodef-validator'] = validator;
const shared = path.join(stage, 'scripts/buildWorkerShared.mjs'), options = fs.readFileSync(shared, 'utf8'), anchor = '    bundle: true,\n';
if (options.split(anchor).length !== 2) fail(`${shared}: no single "bundle: true," to add the aliases to`);
// (Orthros: minify identifiers and target modern browsers as rsbuild.config.ts does, instead of ios14 + unminified names)
const patchedShared = options
  .replace(anchor, `${anchor}    alias: ${JSON.stringify(alias)},\n`)
  .replace('    minifyIdentifiers: false,\n', '    minifyIdentifiers: !watch,\n')
  .replace("    target: watch ? undefined : ['ios14'],\n", "    target: watch ? undefined : ['chrome120', 'firefox121', 'safari17.2'],\n");
fs.writeFileSync(shared, patchedShared);
// What the mesher bundles carried for nothing — one esbuild call builds all three, mesherWasm.js (the WebAssembly mesher,
// the default: every first join downloads it before its world), mesher.js (the JavaScript mesher, the rendererMesher
// option "legacy-js") and lightOwnerWorker.js; threeWorker.js keeps its own:
// - prismarine-chat (only prismarine-block's getSignText, which no mesher calls), readable-stream (only protodef's
//   stream classes), @zardoy/maxrects-packer (the page packs the atlases): stubs;
// - lodash.reduce and lodash.get: the client's own small versions, as its page has them (src/shims/, rsbuildSharedConfig.ts);
// - mc-assets' blocksAtlases.json, only when the installed renderer's meshers take the page's atlas instead
//   (mesher-shared/models.ts sets globalThis.blocksAtlasJson from the data the page sends, which shaderCubeBridge.ts and
//   render-from-wasm.ts read before the bundled one): with a renderer whose models.ts does not, the bundled atlas is all
//   the shader cubes' texture mapping has — an empty one turns every cube block to the heavier vertex path, silently.
// Together ~390 KB not compressed, ~75 KB on the wire in mesherWasm.js.
const stubChat = path.join(stage, 'stub-prismarine-chat.cjs');
fs.writeFileSync(stubChat, 'module.exports = () => class ChatMessage {};\n');
const stubStream = path.join(stage, 'stub-readable-stream.cjs');
fs.writeFileSync(stubStream, 'class S {} module.exports = { Transform: S, Readable: S, Writable: S, Duplex: S, PassThrough: S };\n');
const stubMaxrects = path.join(stage, 'stub-maxrects-packer.cjs');
fs.writeFileSync(stubMaxrects, 'exports.MaxRectsPacker = class {};\n');
const mesherScript = path.join(stage, 'scripts/buildMesherWorker.mjs');
const mesherSrc = fs.readFileSync(mesherScript, 'utf8');
const mesherAnchor = '    plugins: [wasmPlugin]\n';
if (mesherSrc.split(mesherAnchor).length !== 2) fail(`${mesherScript}: no single plugins anchor`);
const mesherAlias = { ...alias, 'prismarine-chat': stubChat, 'readable-stream': stubStream, '@zardoy/maxrects-packer': stubMaxrects };
for (const [request, shim] of [['lodash.reduce', 'src/shims/lodashReduce.js'], ['lodash.get', 'src/shims/lodashGet.js']]) {
  if (fs.existsSync(shim)) mesherAlias[request] = path.resolve(shim);
}
const models = path.join(installed, 'src/mesher-shared/models.ts');
const atlasFromPage = fs.existsSync(models) && /\(globalThis as any\)\.blocksAtlasJson\s*=/.test(fs.readFileSync(models, 'utf8'));
if (atlasFromPage) mesherAlias['mc-assets/dist/blocksAtlases.json'] = empty;
else console.log(`renderer workers: ${lock.package}'s meshers read their bundled blocksAtlases.json (mesher-shared/models.ts does not take the page's): kept`);
fs.writeFileSync(mesherScript, mesherSrc.replace(mesherAnchor, `    alias: ${JSON.stringify(mesherAlias)},\n${mesherAnchor}`));
fs.copyFileSync(path.join(installed, 'package.json'), path.join(stage, 'package.json'));
// (the folder pnpm made for the package: its dependencies beside it)
fs.symlinkSync(path.dirname(installed), path.join(stage, 'node_modules'));
for (const script of ['buildMesherWorker.mjs', 'buildThreeWorker.mjs']) {
  const r = spawnSync(process.execPath, [path.join(stage, 'scripts', script)], { cwd: stage, stdio: 'inherit' });
  if (r.status !== 0) fail(`${script} failed`);
}
for (const name of BUNDLES) {
  const from = path.join(stage, 'dist', name), to = path.join('dist', name);
  if (!fs.existsSync(from)) { if (name.endsWith('.map')) continue; fail(`the rebuild made no ${name}`); }
  // (a new file: dist/ may be hard-linked into a served engines folder — dev.sh serve)
  fs.rmSync(to, { force: true });
  fs.copyFileSync(from, to);
}
console.log(`renderer workers: ${BUNDLES.filter((n) => !n.endsWith('.map')).join(', ')} rebuilt from ${lock.package} ${version}${patched ? ' (patched)' : ''}`);
// (the binary the client's build copied next to the workers — scripts/copyMesherWorkers.ts)
const wasmFile = path.join('dist', path.basename(lock.wasmMesher.file));
if (!fs.existsSync(wasmFile)) fail(`the build made no ${wasmFile}`);
try {
  const unlifted = unliftMesherWasm(fs.readFileSync(wasmFile), lock.wasmMesher);
  await checkMesherLight(unlifted, path.join(installed, 'src/wasm-mesher/runtime-build/wasm_mesher.js'));
  fs.rmSync(wasmFile, { force: true });
  fs.writeFileSync(wasmFile, unlifted);
} catch (err) {
  fail(`the mesher's light: ${err.message}`);
}
console.log(`renderer workers: ${wasmFile} gives the game's light levels (0-15 checked)`);
