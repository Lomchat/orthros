// The blocks the private worlds' server (26.3) has and a browser world's version (1.21.4) has not, each with the one Space
// Squid's generator puts in its place (its worldGenerations/noise.js mapState): tools/minecraft/world-import-blocks.json,
// which the copy of a browser world reads (WorldImportTerrain.java) — there the game's own block stays. Run again when
// either version, or that function's substitutions, change:
//   node tools/minecraft/world-import-blocks.mjs <client tree> > tools/minecraft/world-import-blocks.json
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const SOURCE = '1.21.4', TARGET = '26.3';
const req = createRequire(path.join(path.resolve(process.argv[2] ?? '.'), 'package.json')), data = req('minecraft-data');
const old = data(SOURCE).blocksByName, { getRenamedData } = req('flying-squid/dist/blockRenames');
// (the substitutions are the generator's own, read from its source: it does not export them)
const source = fs.readFileSync(req.resolve('flying-squid/dist/lib/worldGenerations/noise.js'), 'utf8');
const part = (name) => { const found = new RegExp(`const ${name} = ([\\s\\S]*?);\\n`).exec(source)?.[1]; if (!found) throw new Error(`noise.js: no ${name}`); return new Function(`return ${found}`)(); };
const ALIASES = part('ALIASES'), PLANTISH = part('PLANTISH'), woodSuffix = part('woodSuffix');
const resolve = (name) => {
  if (old[name]) return name;
  if (old[ALIASES[name]]) return ALIASES[name];
  if (ALIASES[name] === 'air' || PLANTISH.test(name)) return 'air';
  const suffix = woodSuffix.exec(name)?.[0];
  return suffix && old[`oak${suffix}`] ? `oak${suffix}` : undefined;
};
const shown = {};
for (const { name } of data(TARGET).blocksArray) {
  const as = resolve(getRenamedData('blocks', name, TARGET, SOURCE) ?? name) ?? resolve(name) ?? 'stone';
  if (as !== name) shown[name] = as;
}
// (iron_chain: the stone of the worlds made before r18; since then 1.21.4's chain, the same block once upgraded)
shown.iron_chain = 'stone';
console.log(JSON.stringify(shown));
