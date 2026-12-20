#!/usr/bin/env node
// Space Squid's saves of item stacks and block entities (the client's single player, @zardoy/flying-squid with Orthros'
// patch of it: dist/lib/itemNbt.js, dist/lib/blockEntityItems.js) checked against the game's own, 1.21.4's
// (docs/browser-ports.md, "Minecraft ports", "Browser single player"). Mojang's official 1.21.4 server (lock.json
// client.itemComponents: its jar and its mappings, downloaded once into the builds' cache — read, never served, never run
// as a server —), its names given back (RemapServer.java), makes the cases: ItemComponentCases.java — every item's own
// components put on another item and taken away, the creative tabs' stacks, values for what no item has of itself: every
// data component the game saves — and BlockEntityCases.java — block entities placed from stacks, the items they drop.
// Then each stack's network form, read as the client and Space Squid keep it (minecraft-protocol), saved by Space Squid
// must be the game's save; the game's save read back by Space Squid its network form again; each block entity Space Squid
// makes from a stack has the game's fields, and the item it drops the game's components. About a minute the first time
// (the download, the renaming), 20 s after.
//   node tools/minecraft/item-components.mjs <client tree> [--java <java 21>] [--write-squid-check]
//     --write-squid-check: squid-check.mjs's stacks (squid-check-components.json) written again from the cases, one of
//     each kind (a component added, or taken away), as the client and Space Squid keep them
// Cache: /tmp/orthros-scratch/mcbuild/cache/item-components/<version>/ (the named jar, the classes, the cases).
import crypto from 'node:crypto';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { officialServer, javaFor, SERVERS_CACHE } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const tree = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : undefined;
if (!tree) { console.error('usage: item-components.mjs <client tree> [--java <java 21>]'); process.exit(2); }
const pin = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.itemComponents;
const version = pin.version;
const digest = (algo, data) => crypto.createHash(algo).update(data).digest('hex');
const cache = `/tmp/orthros-scratch/mcbuild/cache/item-components/${version}`;
fs.mkdirSync(cache, { recursive: true });

// ---------------------------------------------------------------- the game's cases
const { classpath } = officialServer(version, { server: pin.server, javaMajor: pin.javaMajor });
const java = javaFor(pin.javaMajor, opt('--java'));
const javac = path.join(path.dirname(java), 'javac');
const versionJar = classpath.find((c) => c.includes(`${path.sep}versions${path.sep}`));
// (Mojang's mappings of that server: ProGuard's text)
const mappings = path.join(SERVERS_CACHE, version, 'server.txt');
if (!fs.existsSync(mappings) || digest('sha1', fs.readFileSync(mappings)) !== pin.mappings.sha1) {
  execFileSync('curl', ['-sfL', '--max-time', '300', '-o', mappings, pin.mappings.url], { stdio: 'inherit' });
}
const mapped = fs.readFileSync(mappings);
if (mapped.length !== pin.mappings.size || digest('sha1', mapped) !== pin.mappings.sha1) throw new Error(`${mappings}: not the mappings lock.json pins`);
const source = (name) => fs.readFileSync(path.join(here, name));
const ASM = ['--add-exports', 'java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED', '--add-exports', 'java.base/jdk.internal.org.objectweb.asm.commons=ALL-UNNAMED'];
// (in the cache: the game's classes write their logs/ where they run)
const run = (cmd, argv) => execFileSync('nice', ['-n', '15', cmd, ...argv], { cwd: cache, stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
/** `make()` run again only when `inputs` changed (their digest beside `file`) */
const once = (file, inputs, make) => {
  const stamp = `${file}.inputs`, sum = digest('sha256', Buffer.concat(inputs));
  if (fs.existsSync(file) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sum) return;
  fs.rmSync(file, { recursive: true, force: true });
  make();
  fs.writeFileSync(stamp, sum);
};
const named = path.join(cache, 'server-named.jar');
once(named, [fs.readFileSync(versionJar), mapped, source('RemapServer.java')], () => {
  const classes = fs.mkdtempSync(path.join(cache, 'remap-'));
  run(javac, [...ASM, '-d', classes, path.join(here, 'RemapServer.java')]);
  run(java, [...ASM, '-cp', classes, 'RemapServer', mappings, versionJar, named]);
  fs.rmSync(classes, { recursive: true, force: true });
});
const cp = [named, ...classpath.filter((c) => c !== versionJar)].join(':');
const classes = path.join(cache, 'classes');
once(classes, [fs.readFileSync(named), source('ItemComponentCases.java'), source('BlockEntityCases.java')], () => {
  fs.mkdirSync(classes);
  run(javac, ['-nowarn', '-cp', cp, '-d', classes, path.join(here, 'ItemComponentCases.java'), path.join(here, 'BlockEntityCases.java')]);
});
const itemCases = path.join(cache, 'item-cases.jsonl'), blockCases = path.join(cache, 'block-entity-cases.jsonl');
once(itemCases, [fs.readFileSync(path.join(classes, 'ItemComponentCases.class'))], () => run(java, ['-Xmx1500m', '-cp', `${classes}:${cp}`, 'ItemComponentCases', itemCases]));
once(blockCases, [fs.readFileSync(path.join(classes, 'BlockEntityCases.class'))], () => run(java, ['-Xmx1500m', '-cp', `${classes}:${cp}`, 'BlockEntityCases', blockCases]));

// ---------------------------------------------------------------- Space Squid's, against them
const req = createRequire(path.join(tree, 'package.json'));
const squid = path.dirname(req.resolve('flying-squid/package.json'));
const sreq = createRequire(path.join(squid, 'package.json'));
const mreq = createRequire(sreq.resolve('minecraft-protocol/package.json'));
const nbt = sreq('prismarine-nbt');
const mcData = sreq('minecraft-data')(version);
const Item = sreq('prismarine-item')(version);
const itemNbt = sreq('./dist/lib/itemNbt.js');
// (a tree before Space Squid saved them: none)
const blockEntityItems = fs.existsSync(path.join(squid, 'dist/lib/blockEntityItems.js')) ? sreq('./dist/lib/blockEntityItems.js') : undefined;
// (minecraft-protocol's reader and writer of a Slot, as the client and Space Squid have stacks in memory)
const compiler = new (mreq('protodef').Compiler.ProtoDefCompiler)();
compiler.addTypes(mreq('./src/datatypes/compiler-minecraft'));
compiler.addProtocol(mcData.protocol, ['play', 'toClient']);
mreq('prismarine-nbt').addTypesToCompiler('big', compiler);
const proto = compiler.compileProtoDefSync();
const readSlot = (buf) => { const { value, size } = proto.read(buf, 0, 'Slot'); if (size !== buf.length) throw new Error(`read ${size} of ${buf.length} bytes`); return value; };
const parse = (b64) => nbt.parseUncompressed(Buffer.from(b64, 'base64'), 'big');
/** typed NBT and network data compared: types and values, objects' keys in any order, a root's empty name ignored */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' && !ArrayBuffer.isView(v)
  ? Object.fromEntries(Object.keys(v).sort().filter((k) => !(k === 'name' && v[k] === '' && 'type' in v)).map((k) => [k, canon(v[k])]))
  : ArrayBuffer.isView(v) ? [...v] : typeof v === 'bigint' ? String(v) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const songs = { names: (mcData.loginPacket?.dimensionCodec?.['minecraft:jukebox_song']?.entries ?? []).map((e) => e.key) };
/** a network stack in a comparable form: its components by type; what has no order in the game (enchantments, a block
 * state's properties) sorted; a song by its id or its key the same one */
const slotForm = (s) => {
  if (!s?.itemCount) return { itemCount: 0 };
  const data = (c) => {
    const d = c.data;
    if (c.type === 'enchantments' || c.type === 'stored_enchantments') return { ...d, enchantments: [...d.enchantments].sort((a, b) => a.id - b.id) };
    if (c.type === 'bundle_contents') return { contents: d.contents.map(slotForm) };
    if (c.type === 'charged_projectiles') return { projectiles: d.projectiles.map(slotForm) };
    if (c.type === 'container') return { contents: d.contents.map(slotForm) };
    if (c.type === 'use_remainder') return slotForm(d);
    if (c.type === 'block_state') return { properties: [...d.properties].sort((a, b) => (a.name < b.name ? -1 : 1)) };
    if (c.type === 'jukebox_playable') return { ...d, hasHolder: undefined, song: d.hasHolder ? songs.names[d.song.songId] : d.song };
    return d;
  };
  return { itemCount: s.itemCount, itemId: s.itemId, components: (s.components ?? []).map((c) => ({ type: c.type, data: data(c) })).sort((a, b) => (a.type < b.type ? -1 : 1)), removed: (s.removeComponents ?? []).map((c) => c.type ?? c).sort() };
};
const failures = [];
const kinds = new Map();
let unreadable = 0;
const lines = fs.readFileSync(itemCases, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// the data-driven registries: Space Squid's (its registry_data) in the game's order
const orders = lines.find((l) => l.orders)?.orders ?? {};
const registries = itemNbt.registriesOf?.(mcData) ?? {};
const registryNotes = Object.entries(orders).filter(([name]) => registries[name]).flatMap(([name, game]) => {
  const ours = registries[name].names;
  const first = game.findIndex((n, i) => ours[i] !== n);
  return first < 0 && ours.length === game.length ? [] : [`${name}: the server's ${ours.length} entries, the game's ${game.length} (first difference at ${first}: ${ours[first]} / ${game[first]})`];
});
for (const c of lines) {
  if (c.orders) continue;
  const kind = c.components || '(none)';
  const count = kinds.get(kind) ?? kinds.set(kind, { ok: 0, failed: 0 }).get(kind);
  let slot;
  try { slot = readSlot(Buffer.from(c.net, 'hex')); } catch { unreadable++; continue; }
  const game = parse(c.nbt);
  const problems = [];
  try {
    const saved = { type: 'compound', value: { id: { type: 'string', value: `minecraft:${mcData.items[slot.itemId].name}` }, ...itemNbt.itemDataToNbt(Item.fromNotch(slot), mcData) } };
    if (!same(saved, game)) problems.push(`saved ${JSON.stringify(canon(saved)).slice(0, 600)}\n      the game's ${JSON.stringify(canon(game)).slice(0, 600)}`);
  } catch (e) { problems.push(`not saved: ${e.stack}`); }
  try {
    const read = Item.toNotch(itemNbt.itemFromNbt(Item, mcData.itemsByName[game.value.id.value.replace('minecraft:', '')], game.value, mcData));
    if (!same(slotForm(read), slotForm(slot))) problems.push(`read back ${JSON.stringify(canon(slotForm(read))).slice(0, 600)}\n      the game's ${JSON.stringify(canon(slotForm(slot))).slice(0, 600)}`);
    // (and written as a LAN guest gets it: the protocol's bytes, read again the same)
    else if (!same(slotForm(readSlot(proto.createPacketBuffer('Slot', read))), slotForm(slot))) problems.push('read back: its bytes differ');
  } catch (e) { problems.push(`not read: ${e.stack}`); }
  if (problems.length) { count.failed++; failures.push(`${kind} (${c.source}):\n    ${problems.join('\n    ')}`); } else count.ok++;
}
// block entities placed from a stack, and what they drop
const KEYS = ['Items', 'CustomName', 'custom_name', 'lock', 'LootTable', 'LootTableSeed', 'patterns', 'sherds', 'item', 'bees', 'profile', 'note_block_sound', 'components'];
let entities = 0;
for (const c of fs.readFileSync(blockCases, 'utf8').trim().split('\n').map((l) => JSON.parse(l))) {
  entities++;
  if (!blockEntityItems) { failures.push(`${c.block}: Space Squid makes no block entity from a stack (no dist/lib/blockEntityItems.js)`); continue; }
  const stack = parse(c.item), game = parse(c.entity).value, gameDrop = parse(c.drop);
  const item = itemNbt.itemFromNbt(Item, mcData.itemsByName[stack.value.id.value.replace('minecraft:', '')], stack.value, mcData);
  const entity = blockEntityItems.applyItem(c.type, {}, item, mcData);
  const problems = KEYS.filter((k) => !(k === 'Items' && !(k in entity)) && !(k === 'bees' && !(k in game) && !(k in entity)) && !same(entity[k], game[k]))
    .map((k) => `placed: ${k} ${JSON.stringify(canon(entity[k]))?.slice(0, 400)}, the game's ${JSON.stringify(canon(game[k]))?.slice(0, 400)}`);
  const dropped = new Item(mcData.itemsByName[gameDrop.value.id.value.replace('minecraft:', '')].id, 1);
  dropped.components = blockEntityItems.dropComponents(c.type, game, dropped.name, mcData);
  dropped.componentMap = new Map(dropped.components.map((x) => [x.type, x]));
  const ours = { type: 'compound', value: { id: gameDrop.value.id, ...itemNbt.itemDataToNbt(dropped, mcData) } };
  if (!same(ours, gameDrop)) problems.push(`dropped ${JSON.stringify(canon(ours)).slice(0, 500)}, the game's ${JSON.stringify(canon(gameDrop)).slice(0, 500)}`);
  if (problems.length) failures.push(`${c.block}:\n    ${problems.join('\n    ')}`);
}
const types = new Set([...kinds.keys()].flatMap((k) => k.split(',')).filter((t) => t && t !== '(none)' && !t.startsWith('!')));
if (args.includes('--write-squid-check')) {
  const one = new Map();
  for (const c of lines) {
    if (c.orders || !c.components || one.has(c.components)) continue;
    try { one.set(c.components, readSlot(Buffer.from(c.net, 'hex'))); } catch {}
  }
  fs.writeFileSync(path.join(here, 'squid-check-components.json'), JSON.stringify([...one.values()], (k, v) => (typeof v === 'bigint' ? String(v) : v)));
}
for (const f of failures.slice(0, 12)) console.log(`FAILED ${f}`);
for (const note of registryNotes) console.log(`registry ${note}`);
console.log(`${lines.length - 1} stacks (${types.size} components, each also taken away), ${entities} block entities: ${failures.length} failed${unreadable ? `; ${unreadable} the protocol library cannot read (minecraft-data's 1.21.4 protocol)` : ''}`);
process.exitCode = failures.length ? 1 : 0;
