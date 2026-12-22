#!/usr/bin/env node
// What the browser's single player (Space Squid, the client's dependency @zardoy/flying-squid: its commands, from
// Orthros' dependency patch of it) needs to know of its game version to read and answer commands as the game does, and
// minecraft-data lacks: the tags of items, blocks, entity types and enchantments (#planks in /clear and /fill,
// @e[type=#skeletons], the items an enchantment supports and the enchantments it excludes), the items each data component
// is of by default, their rarity, the names that are an item's and not its block's. Read from the reports and the data
// the vanilla server of lock.json `client.redstoneTables` writes of itself (its own data generator, net.minecraft.data.Main
// --reports --server; official-server.mjs: Mojang's pinned jar, downloaded once into the builds' cache) — read, never
// served. Generated once per game version and kept in the dependency patch (dist/lib/commands/tables.json), checked by
// the SHA-256 of lock.json `client.commandTables`: no player's browser fetches anything, a build needs no jar.
//
//   node tools/minecraft/command-tables.mjs --out <dir>     writes <dir>/tables.json, checks it against the lock
//   node tools/minecraft/command-tables.mjs --check <dir>   only checks the table against the lock
//   (dir: Space Squid's dist/lib/commands, e.g. an editable copy of dev.sh dep-patch)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { client } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const pin = client.commandTables;
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: command-tables.mjs --out <dir> | --check <dir>'); process.exit(2); }
const file = path.join(path.resolve(out), pin.file);
const short = (id) => id.replace(/^(#?)minecraft:/, '$1');

if (!args.includes('--check')) {
  const { server, javaMajor } = client.redstoneTables;
  const { classpath } = officialServer(pin.version, { server, javaMajor });
  const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'command-tables-'));
  try {
    execFileSync(javaFor(javaMajor), ['-Xmx1500m', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), 'net.minecraft.data.Main', '--reports', '--server', '--output', work],
      { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
    /** a registry's tags as the data has them, a tag among them as #its name: { name: 'a b #c' } */
    const tags = (registry) => {
      const root = path.join(work, 'data/minecraft/tags', registry);
      return Object.fromEntries(fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.json')).sort()
        .map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(root, f), 'utf8')).values.map((v) => short(v.id ?? v)).join(' ')]));
    };
    const items = Object.entries(JSON.parse(fs.readFileSync(path.join(work, 'reports/items.json'), 'utf8')));
    const blocks = JSON.parse(fs.readFileSync(path.join(work, 'reports/blocks.json'), 'utf8'));
    const components = {}, rarity = {};
    for (const [id, item] of items) {
      for (const c of Object.keys(item.components)) (components[short(c)] ??= []).push(short(id));
      const r = item.components['minecraft:rarity'];
      if (r !== 'common') (rarity[r] ??= []).push(short(id));
    }
    // (a component of every item is a word, its items a list)
    const all = Object.keys(components).filter((c) => components[c].length === items.length);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify({
      tags: Object.fromEntries(['item', 'block', 'entity_type', 'enchantment'].map((r) => [r, tags(r)])),
      components: { '': all.join(' '), ...Object.fromEntries(Object.entries(components).filter(([c]) => !all.includes(c)).map(([c, names]) => [c, names.join(' ')])) },
      rarity: Object.fromEntries(Object.entries(rarity).map(([r, names]) => [r, names.join(' ')])),
      // (an item and a block of one name, its name the item's: item.minecraft.wheat)
      itemNames: items.filter(([id, { components: c }]) => blocks[id] && !String(c['minecraft:item_name']).includes('"block.')).map(([id]) => short(id)).join(' ')
    })}\n`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (got !== pin.sha256) {
  console.error(`${file}: SHA-256 ${got}, lock.json client.commandTables says ${pin.sha256} for ${pin.version} (a new game version: update the lock and the dependency patch)`);
  process.exitCode = 1;
} else console.log(`${file}: the command tables of ${pin.version} (lock.json client.commandTables)`);
