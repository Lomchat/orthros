#!/usr/bin/env node
// The animals each biome gives its new land in the browser's single player (Space Squid, the client's dependency
// @zardoy/flying-squid, Orthros' patch of it: dist/lib/creatures/), read from the vanilla data pack of the servers
// lock.json `client.creatureTables` names (Mojang's own jars: official-server.mjs) — read, never served: each biome's creatures
// (its spawners: weight, group), how likely a chunk has some, the blocks they are born on and the biomes that give them a
// coat. Generated once and kept in the dependency patch (dist/lib/creatures/tables.json), checked by the SHA-256 of the lock: a
// build needs no jar.
//   node tools/minecraft/creature-tables.mjs --out <dir>     writes <dir>/tables.json, checks it against the lock
//   node tools/minecraft/creature-tables.mjs --check <dir>   only checks the table against the lock
//   (dir: Space Squid's dist/lib/creatures, e.g. an editable copy of dev.sh dep-patch)
// { "spawns": { "<type> <weight> <least> <most>,…": "<biome> …" }, "chance": { "<creature_spawn_probability>": "<biome> …" } (0.1 the
//   others), "before": { "<version>": the spawns of the biomes that had others before it },
//   "ground": { <type>: "<block> …" } (the tag its checkSpawnRules reads; Animal's: "animal"), "biomes": { <tag>: "<biome> …" }, "wolves": { <variant>: "<biome> …" } }
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { officialServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { client } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const pin = client.creatureTables;
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: creature-tables.mjs --out <dir> | --check <dir>'); process.exit(2); }
const file = path.join(path.resolve(out), pin.file);

/** the tag each animal's own checkSpawnRules reads for the block under it (SpawnPlacements; the others: Animal's) */
const GROUND = {
  animal: 'animals_spawnable_on', rabbit: 'rabbits_spawnable_on', wolf: 'wolves_spawnable_on', fox: 'foxes_spawnable_on', goat: 'goats_spawnable_on', armadillo: 'armadillo_spawnable_on',
  parrot: 'parrots_spawnable_on', mooshroom: 'mooshrooms_spawnable_on', frog: 'frogs_spawnable_on', polar_bear: 'polar_bears_spawnable_on_alternate', turtle: 'sand'
};
const BIOMES = ['spawns_white_rabbits', 'spawns_gold_rabbits', 'spawns_snow_foxes', 'spawns_cold_variant_frogs', 'spawns_warm_variant_frogs', 'polar_bears_spawn_on_alternate_blocks'];
const strip = (id) => id.replace(/^minecraft:/, '');

/** a server's own data pack, unpacked: its JSON files by their path under data/minecraft/ */
const dataOf = (version, source) => {
  const { classpath } = officialServer(version, source);
  const jar = classpath.find((c) => c.includes(`${path.sep}versions${path.sep}`));
  const dir = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'creature-tables-'));
  execFileSync('bsdtar', ['-xf', jar, '-C', dir, 'data/minecraft/worldgen/biome', 'data/minecraft/tags']);
  // (a registry of 1.20.5 and later)
  try { execFileSync('bsdtar', ['-xf', jar, '-C', dir, 'data/minecraft/wolf_variant'], { stdio: 'ignore' }); } catch {}
  const root = path.join(dir, 'data/minecraft');
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, `${name}.json`), 'utf8'));
  const list = (name) => fs.readdirSync(path.join(root, name)).sort().map((f) => f.replace(/\.json$/, ''));
  const tag = (kind, name) => [...new Set(read(`tags/${kind}/${name}`).values.flatMap((id) => (id.startsWith('#') ? tag(kind, strip(id.slice(1))) : [strip(id)])))];
  return { read, list, tag, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
};
/** each biome's creatures as text, by the biomes that have them (none left out) */
const spawnsOf = ({ read, list }) => Object.fromEntries(list('worldgen/biome').map((biome) => {
  const creatures = read(`worldgen/biome/${biome}`).spawners?.creature ?? [];
  return [biome, creatures.map(({ type, weight, minCount, maxCount }) => `${strip(type)} ${weight} ${minCount} ${maxCount}`).join(',')];
}));
const byValue = (entries) => {
  const groups = {};
  for (const [biome, value] of entries) (groups[value] ??= []).push(biome);
  return Object.fromEntries(Object.entries(groups).map(([value, biomes]) => [value, biomes.join(' ')]));
};

if (!args.includes('--check')) {
  const source = client[pin.server];
  const data = dataOf(source.version, source);
  const now = spawnsOf(data);
  const table = {
    version: source.version,
    spawns: byValue(Object.entries(now).filter(([, creatures]) => creatures)),
    chance: byValue(data.list('worldgen/biome').map((biome) => [biome, data.read(`worldgen/biome/${biome}`).creature_spawn_probability ?? 0.1]).filter(([biome, chance]) => now[biome] && chance !== 0.1)),
    before: {},
    ground: Object.fromEntries(Object.entries(GROUND).map(([type, tag]) => [type, data.tag('block', tag).join(' ')])),
    biomes: Object.fromEntries(BIOMES.map((tag) => [tag, data.tag('worldgen/biome', tag).join(' ')])),
    wolves: Object.fromEntries(data.list('wolf_variant').map((variant) => {
      const { biomes } = data.read(`wolf_variant/${variant}`);
      return [variant, (typeof biomes !== 'string' ? biomes.map(strip) : biomes.startsWith('#') ? data.tag('worldgen/biome', strip(biomes.slice(1))) : [strip(biomes)]).join(' ')];
    }))
  };
  data.done();
  for (const [since, { version, ...older }] of Object.entries(pin.before)) {
    const earlier = dataOf(version, older);
    // (a biome of today's that version did not have: today's)
    table.before[since] = byValue(Object.entries(spawnsOf(earlier)).filter(([biome, creatures]) => biome in now && creatures !== now[biome]));
    earlier.done();
  }
  fs.writeFileSync(file, `${JSON.stringify(table)}\n`);
}
const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (got !== pin.sha256) {
  console.error(`${file}: SHA-256 ${got}, lock.json client.creatureTables says ${pin.sha256} (a new game version: update the lock and the dependency patch)`);
  process.exitCode = 1;
} else console.log(`${file}: the creatures of ${client[pin.server].version} (lock.json client.creatureTables)`);
