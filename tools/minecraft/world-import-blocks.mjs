// The blocks a browser world (1.21.4) could not show of the land its generator makes (Space Squid's: the game's own data of
// 26.3), each with the one it puts in its place (its worldGenerations/noise.js mapState): tools/minecraft/world-import-blocks.json,
// which the copy of a browser world reads (WorldImportTerrain.java) — there the game's own block stays. It names the private
// worlds' server it is made for (`target`, lock.json `server`), the only one the copy is made by (worlds.mjs BROWSER_IMPORT): a
// block that server has and the generator's version has not (26.4's ice caves) was never shown as another, the browser world's
// own block is kept there. Run again when one of the three versions, or that function's substitutions, change:
//   node tools/minecraft/world-import-blocks.mjs <client tree> > tools/minecraft/world-import-blocks.json
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const SOURCE = '1.21.4', GENERATOR = '26.3';
const { version: TARGET, dataVersion } = JSON.parse(fs.readFileSync(new URL('./lock.json', import.meta.url), 'utf8')).server;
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
  if (!data(GENERATOR).blocksByName[name]) continue;
  const as = resolve(getRenamedData('blocks', name, TARGET, SOURCE) ?? name) ?? resolve(name) ?? 'stone';
  if (as !== name) shown[name] = as;
}
// (iron_chain: the stone of the worlds made before r18; since then 1.21.4's chain, the same block once upgraded)
shown.iron_chain = 'stone';
// (the biomes too: those its chunks name as another — the copy does not take its land for a data pack's there —, and the
// later ones, whose land is not in it: its own biome kept there)
const missing = (version) => data(TARGET).biomesArray.map((b) => b.name).filter((name) => !data(version).biomesByName[name]);
console.log(JSON.stringify({ target: { version: TARGET, dataVersion }, generator: GENERATOR, newerBiomes: missing(SOURCE), laterBiomes: missing(GENERATOR), shown }));
