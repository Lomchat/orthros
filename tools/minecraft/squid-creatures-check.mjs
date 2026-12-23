#!/usr/bin/env node
// The animals born with the land in the browser's single player (Space Squid: @zardoy/flying-squid, Orthros' patch of it:
// dist/lib/creatures/) against the game's own: (states) what each of the 1.21.4 states is to an animal looking for a place,
// against the vanilla server's classes; (land) the animals of the new chunks of one seed, biome by biome, against those a vanilla
// 1.21.4 server made of it — tools/minecraft/squid-creatures-traces.json, recorded with --vanilla: their kind, place, turn, coat,
// young ones, a horse's strength —. The land itself is minecraft-worldgen's (26.3's), its trees and flowers not all the same: where
// it is, the animals are the same ones, so most chunks are compared to the letter and all of them by their numbers.
// Then what a trace does not show: (saves) a world left and opened again, a chunk made that no player had, a page closed before
// the land was written, a world of before: each animal once, none where there was one's land already; the rule and the flat worlds that
// have none; a second player; (life) an animal's days: a stroll, a hurt, a floor dug under it, its young grown up; (versions)
// what the clients of each version are told; (cost) a tick with 200 of them.
//   node tools/minecraft/squid-creatures-check.mjs <client tree> [--squid <copy>] [--worldgen <copy>] [--only <part>,…] [--deep]
//     --deep: the land of every recorded biome (some 4,000 chunks, minutes), not of the few of an ordinary run
//   node tools/minecraft/squid-creatures-check.mjs <client tree> --vanilla [--port 27301]   records the traces: a scratch
//     vanilla server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1, its game frozen, its animals read in what it
//     saves; and ours on that server's own land, which must be the same to the last bit
import assert from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, namedServer } from './official-server.mjs';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { useCommand } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const VALUED = ['--squid', '--worldgen', '--only', '--port'];
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1])) ?? '.');
const TRACES = path.join(here, 'squid-creatures-traces.json');
const scratch = `/tmp/orthros-scratch/squid-creatures-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid'), worldgen: arg('--worldgen') });
const { Vec3 } = h.req('vec3');
const squidReq = createRequire(h.req.resolve('flying-squid/package.json'));
const nbt = h.req('prismarine-nbt');
const VERSION = '1.21.4';
const mcData = h.req('minecraft-data')(VERSION);
/** enough of a server for the modules that only read its version's data */
const data = { mcData, PrismarineBlock: squidReq('prismarine-block')(VERSION), PrismarineItem: squidReq('prismarine-item')(VERSION), supportFeature: (f) => mcData.supportFeature(f) };
const say = (text) => process.stderr.write(`${text}\n`);
const SEED = '12345';
/** the biomes of an ordinary run, 7 chunks a side each */
const SOME = ['plains', 'savanna', 'forest', 'jungle', 'snowy_taiga', 'meadow'];

/** runs "<value base 36>*<count base 36>,…" */
const expand = (runs) => runs.split(',').flatMap((run) => { const [v, n = '1'] = run.split('*'); return new Array(parseInt(n, 36)).fill(parseInt(v, 36)); });

/** an animal as text: all that is drawn from the seed */
const asText = (value) => {
  const n = nbt.simplify({ type: 'compound', value });
  const id = n.id.replace('minecraft:', '');
  const own = (n.attributes ?? []).filter((a) => /horse|donkey|llama/.test(id) && !/follow_range/.test(a.id)).map((a) => `${a.id.slice(10)}=${a.base}`).sort();
  return [id, n.Pos.join(' '), n.Rotation[0], n.Age < 0 ? 'young' : '', n.LeftHanded ? 'left' : '',
    ['Color', 'RabbitType', 'variant', 'Type', 'MainGene', 'HiddenGene', 'Variant', 'Strength', 'IsScreamingGoat', 'HasLeftHorn', 'HasRightHorn', 'HomePosX'].filter((k) => n[k] !== undefined).map((k) => `${k}=${n[k]}`).join(' '),
    own.join(' '), (n.HandItems ?? []).map((i) => i.id ?? '').join('')].join('|');
};
const isAnimal = (value) => mcData.entitiesByName[value.id?.value?.slice(10)]?.type === 'animal';

// ================================================================================================ the vanilla server's
/** its animals and ours on its own land: { area: { at, size, chunks: { "x,z": [animal, …] } } } */
async function record() {
  const { creatures: _, ...pins } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client;
  fs.mkdirSync(scratch, { recursive: true });
  const named = namedServer(VERSION, pins.redstoneTables);
  execFileSync(javaFor(pins.redstoneTables.javaMajor), ['-Xmx1g', '-XX:ActiveProcessorCount=2', '-cp', named.classpath, path.join(here, 'DumpSpawnStates.java'), path.join(scratch, 'states.txt')], { cwd: scratch, stdio: ['ignore', 'ignore', 'inherit'] });
  const traces = { version: VERSION, seed: SEED, states: fs.readFileSync(path.join(scratch, 'states.txt'), 'utf8'), areas: {} };
  const tables = h.lib('creatures/tables.json');
  const biomes = [...new Set(Object.entries(tables.spawns).filter(([creatures]) => !creatures.startsWith('strider')).flatMap(([, of]) => of.split(' ')))];
  // (a few biomes a server: its heap is small)
  for (let from = 0; from < biomes.length; from += 8) {
    const dir = path.join(scratch, `vanilla-${from}`);
    const server = await vanillaServer({ dir, port: Number(arg('--port') ?? 27301), properties: { 'level-type': 'minecraft\\:normal', 'level-seed': SEED, 'generate-structures': false, 'pause-when-empty-seconds': 0 } });
    const areas = [];
    try {
      const run = (c) => server.rcon.run(c);
      await run('tick freeze');
      await run('gamerule doMobSpawning false');
      for (const biome of biomes.slice(from, from + 8)) {
        const found = /\[(-?\d+), (?:-?\d+|~), (-?\d+)\]/.exec(await run(`execute positioned 0 100 0 run locate biome minecraft:${biome}`));
        if (!found) { say(`vanilla: no ${biome} near`); continue; }
        const [cx, cz] = [found[1], found[2]].map((v) => Math.floor(v / 16));
        const [x0, z0, x1, z1] = [cx - 5, cz - 5, cx + 5, cz + 5].map((v, i) => v * 16 + (i > 1 ? 15 : 0));
        await run(`forceload add ${x0} ${z0} ${x1} ${z1}`);
        for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1], [cx * 16, cz * 16]]) await until(`the land of ${biome}`, async () => /passed/.test(await run(`execute if loaded ${x} 100 ${z}`)), 240000);
        await sleep(300);
        await run('save-all flush');
        await run(`forceload remove ${x0} ${z0} ${x1} ${z1}`);
        areas.push([biome, cx, cz]);
        say(`vanilla: ${biome} at ${cx} ${cz}`);
      }
    } finally { await server.stopServer(); }
    for (const [biome, cx, cz] of areas) traces.areas[biome] = { at: [cx, cz], chunks: await onItsLand(path.join(dir, 'world'), cx, cz) };
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.writeFileSync(TRACES, `${JSON.stringify(traces)}\n`);
  say(`recorded: ${Object.keys(traces.areas).length} biomes, ${Object.values(traces.areas).reduce((n, { chunks }) => n + Object.values(chunks).flat().length, 0)} animals`);
}

/** the animals a vanilla server saved around a chunk, ours made on the same chunks: equal, or it fails */
async function onItsLand(world, cx, cz) {
  const Anvil = squidReq('prismarine-provider-anvil').Anvil(VERSION);
  const { BiomeZoom, obfuscateSeed } = squidReq('minecraft-worldgen/dist/biome/zoom');
  const { spawn } = h.lib('creatures/worldSpawn.js').createWorldSpawn(data, { isPlayed: () => true });
  const land = new Anvil(path.join(world, 'region')), entities = new Anvil(path.join(world, 'entities'));
  const columns = new Map();
  const columnAt = async (x, z) => { const key = `${x},${z}`; if (!columns.has(key)) columns.set(key, await land.load(x, z).catch(() => null)); return columns.get(key); };
  const chunks = {};
  for (let x = cx - 4; x <= cx + 4; x++) for (let z = cz - 4; z <= cz + 4; z++) {
    // (those about its spawn were ticking before the game was frozen)
    if (Math.abs(x) < 14 && Math.abs(z) < 14) continue;
    const near = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) near.push(await columnAt(x + dx, z + dz));
    const cellAt = (qx, qy, qz) => near[((qx >> 2) - x + 1) * 3 + (qz >> 2) - z + 1].getBiome({ x: (qx & 3) * 4, y: Math.max(-16, Math.min(79, qy)) * 4, z: (qz & 3) * 4 });
    const zoom = new BiomeZoom(obfuscateSeed(BigInt(SEED)), cellAt);
    const ours = spawn({ column: near[4], chunkX: x, chunkZ: z, seed: BigInt(SEED), biomeAt: (...at) => mcData.biomes[zoom.getBiome(...at)].name, minY: -64, maxY: 319 }).map(asText);
    const theirs = ((await entities.loadRaw(x, z).catch(() => null))?.value.Entities?.value?.value ?? []).filter(isAnimal).map(asText);
    assert.deepEqual(ours.toSorted(), theirs.toSorted(), `the animals of chunk ${x} ${z} on the vanilla server's own land`);
    chunks[`${x},${z}`] = theirs.sort();
  }
  return chunks;
}

// ================================================================================================ the parts
const traces = args.includes('--vanilla') ? undefined : JSON.parse(fs.readFileSync(TRACES, 'utf8'));
const pack = () => ({ zipBuffers: [{ name: 'worldgen.zip', data: fs.readFileSync(path.join(tree, 'generated/mc-worldgen-data.zip')) }], workers: 4 });
/** a survival world of the noise generator, `version` 1.21.4 by default */
const survival = (dir, options = {}, before) => h.start(path.join(scratch, dir), {
  generation: { name: 'noise', options: { ...pack(), seed: SEED, structures: options.structures } }, 'view-distance': 2, 'max-view-distance': 2, 'simulation-distance': 4, 'max-players': 3, ...options
}, before);
const mobs = (serv) => Object.values(serv.entities).filter((e) => e.type === 'mob' && !e.dead);
const step = async (serv, n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };

const PARTS = {
  states() {
    const { createPlacement } = h.lib('creatures/placement.js');
    const bitsOf = createPlacement(data);
    const wrong = expand(traces.states).flatMap((bits, state) => (bitsOf(state) === bits ? [] : [`${mcData.blocksByStateId[state].name} (${state}): ${bitsOf(state)}, the game ${bits}`]));
    assert.deepEqual(wrong, [], 'the blocks an animal is born on, in and under');
    return `${expand(traces.states).length} block states as the game's`;
  },

  async land() {
    const { serv, stop } = await survival('land', { structures: false }, (s) => s.stopTickInterval());
    const made = {};
    serv.keepGenerated = (world, x, z, column) => { made[`${x},${z}`] = column.generatedEntities.filter(isAnimal).map(asText).sort(); };
    const sum = { chunks: 0, same: 0, blank: 0 }, ours = {}, theirs = {};
    const names = Object.keys(traces.areas).filter((biome) => args.includes('--deep') || SOME.includes(biome));
    for (const biome of names) {
      const { at: [cx, cz], chunks } = traces.areas[biome];
      const near = (key) => args.includes('--deep') || key.split(',').every((v, i) => Math.abs(v - [cx, cz][i]) <= 3);
      const keys = Object.keys(chunks).filter(near);
      await Promise.all(keys.map((key) => serv.overworld.getColumn(...key.split(',').map(Number))));
      for (const key of keys) {
        const mine = made[key] ?? [];
        sum.chunks++;
        if (mine.join() === chunks[key].join()) sum[mine.length ? 'same' : 'blank']++;
        // (the coats of a herd are one draw: a kind counts by its groups' sizes)
        for (const [all, list] of [[ours, mine], [theirs, chunks[key]]]) for (const one of list) { const kind = one.split('|')[0]; all[kind] = (all[kind] ?? 0) + 1; }
      }
    }
    await stop();
    const total = (all) => Object.values(all).reduce((n, v) => n + v, 0);
    const played = Object.keys(theirs).filter((kind) => kind !== 'donkey' || serv.mobDefs.donkey);
    const list = [...new Set([...Object.keys(theirs), ...Object.keys(ours)])].sort().map((kind) => `${kind} ${ours[kind] ?? 0}/${theirs[kind] ?? 0}`).join(', ');
    const withAnimals = sum.chunks - sum.blank;
    const text = `${sum.chunks} chunks of ${names.length} biomes: ${total(ours)} animals, the game ${total(theirs)}; ${sum.blank} chunks without any in both, ${sum.same} of the ${withAnimals} others the same to the letter (${list})`;
    assert.ok(sum.same >= withAnimals * 0.6, `too few chunks as the game's: ${text}`);
    assert.ok(Math.abs(total(ours) - total(theirs)) <= Math.max(8, total(theirs) * 0.15), `not as many animals as the game: ${text}`);
    for (const kind of played) if (theirs[kind] >= 12) assert.ok(ours[kind] >= theirs[kind] * 0.6 && ours[kind] <= theirs[kind] * 1.5, `not as many ${kind}: ${text}`);
    return text;
  },

  /** a world left, opened again, copied while it is played, played by two: each animal once, as it was */
  async saves() {
    // (a place of the taiga with the most animals within two chunks of it; a chunk of another land that has some)
    const { chunks } = traces.areas.taiga;
    const places = Object.keys(chunks).map((key) => key.split(',').map(Number));
    const around = ([x, z]) => places.filter(([a, b]) => Math.abs(a - x) <= 2 && Math.abs(b - z) <= 2).reduce((n, at) => n + chunks[at.join()].length, 0);
    const [cx, cz] = places.toSorted((a, b) => around(b) - around(a))[0];
    const [fx, fz] = Object.entries(traces.areas.savanna.chunks).find(([, animals]) => animals.filter((a) => a.startsWith('armadillo')).length > 1)[0].split(',').map(Number);
    const at = (x, z) => new Vec3(x * 16 + 8, 200, z * 16 + 8);
    const open = async (dir, options = {}, [x, z] = [cx, cz]) => {
      const one = await survival(dir, { structures: false, gameMode: 1, ...options }, (s) => { s.stopTickInterval(); options.before?.(s); });
      const { serv, player } = one;
      one.warned = [];
      serv.warn = (m) => one.warned.push(String(m));
      one.goTo = async (x, z) => {
        await player.teleport(at(x, z));
        await until('the land about the player', () => { for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (!player.loadedChunks[`${x + dx},${z + dz}`]) return false; return true; }, 60000);
        await sleep(400); // (their entities, read one chunk after the other)
      };
      one.animals = () => Object.fromEntries(mobs(serv).map((e) => { const n = nbt.simplify({ type: 'compound', value: serv.entityToNbt(e) }); return [e.savedUuid, asText(serv.entityToNbt(e)) + n.Health]; }).sort());
      await one.goTo(x, z);
      return one;
    };
    let w = await open('saves');
    const first = w.animals();
    assert.ok(Object.keys(first).length >= 4, `animals about the player: ${Object.keys(first).length}`);
    // (each is told to the player, with its coat)
    await until('the client told of them', () => mobs(w.serv).every((e) => w.bot.entities[e.id]));
    // ---- a chunk made that no player has: its animals wait for one
    const { keepGenerated } = w.serv;
    let born;
    w.serv.keepGenerated = (world, x, z, column) => { born = column.generatedEntities.map(({ UUID }) => h.lib('nbtValues.js').uuidIn({ UUID })); keepGenerated(world, x, z, column); };
    await w.serv.overworld.getColumn(fx, fz);
    assert.ok(born?.length > 1, 'animals in a chunk of the savanna');
    assert.deepEqual(w.animals(), first, 'none of a chunk nobody has in the world');
    await sleep(300);
    await w.stop();
    w = await open('saves');
    assert.deepEqual(w.animals(), first, 'the same animals once the world is opened again');
    await w.goTo(fx, fz);
    assert.ok(born.every((id) => w.animals()[id]), 'those of the chunk made before anybody had it');
    // (what his client has: those there, none left of where he was)
    const seen = () => Object.values(w.bot.entities).filter((e) => e !== w.bot.entity && e.type !== 'player').map((e) => e.id).sort().join();
    const there = () => mobs(w.serv).map((e) => e.id).sort().join();
    await until(`the client's animals: ${seen()}, the server's ${there()}`, () => seen() === there());
    // ---- away and back; one killed stays dead; a copy of the files as they are (a page closed, a machine that stops)
    await w.goTo(cx, cz);
    assert.deepEqual(w.animals(), first, 'the same after a walk away and back');
    await until(`the client's animals once back: ${seen()}, the server's ${there()}`, () => seen() === there());
    const [gone] = mobs(w.serv);
    gone.kill();
    await until('one killed gone', () => !w.serv.entities[gone.id]);
    await w.serv.saveEverything();
    fs.cpSync(path.join(scratch, 'saves'), path.join(scratch, 'cut'), { recursive: true });
    await w.stop();
    const { [gone.savedUuid]: _, ...left } = first;
    w = await open('cut');
    assert.deepEqual(w.animals(), left, 'the files of a world as it was played');
    // ---- a second player sees them, their data in his version's own form
    const guest = await w.join('Invite');
    await guest.player.teleport(at(cx, cz));
    await guest.player.teleport(at(cx, cz).offset(0, 1, 0)); // (who is near is looked at as he moves on)
    await until('the guest told of them', () => mobs(w.serv).every((e) => guest.bot.entities[e.id]), 30000);
    await until('his land', () => Object.keys(guest.player.loadedChunks).length >= 25, 30000);
    await w.stop();
    // ---- the page closed after the animals were written and before their land was: it is made again, they are not
    fs.rmSync(path.join(scratch, 'cut/region'), { recursive: true });
    w = await open('cut');
    assert.deepEqual(w.animals(), left, 'the land made again without its animals twice');
    await w.stop();
    // ---- a world of before (r23): land without a record of its entities gets none
    fs.rmSync(path.join(scratch, 'cut/entities'), { recursive: true });
    w = await open('cut');
    assert.deepEqual(w.animals(), {}, 'no animal in the land a world already has');
    await w.goTo(cx + 12, cz);
    assert.deepEqual(w.warned, [], 'nothing said');
    await w.stop();
    // ---- the rule off, a flat world: none
    w = await open('rule', { before: (serv) => serv.once('pluginsReady', () => serv.setGameRule('spawn_mobs', false)) });
    w.serv.setGameRule('spawn_mobs', false);
    await w.goTo(fx, fz);
    assert.deepEqual(w.animals(), {}, 'none with the spawn_mobs rule off');
    await w.stop();
    w = await open('flat', { generation: { name: 'noise', options: { ...pack(), flat: { layers: [{ block: 'minecraft:grass_block', height: 1 }], biome: 'minecraft:plains', features: false, lakes: false, structure_overrides: [] } } } });
    assert.deepEqual(w.animals(), {}, 'none in a flat world');
    await w.stop();
    return `${Object.keys(first).length} animals, the same ones through a save, a walk away, a copy of the files, land made again`;
  },

  /** an animal's days */
  async life() {
    const { serv, player, stop } = await h.start(path.join(scratch, 'life'), { gameMode: 1, 'max-view-distance': 3, 'simulation-distance': 6 }, (s) => s.stopTickInterval());
    const cmd = (c) => useCommand(serv, player, c);
    const sounds = [];
    const { playSound } = serv;
    serv.playSound = (name, ...more) => { sounds.push(name); return playSound(name, ...more); };
    const floor = 4, on = floor + 1;
    await cmd(`fill -20 ${floor} -20 20 ${floor} 20 grass_block`);
    await player.teleport(new Vec3(0.5, on, 0.5));
    await sleep(200);
    const summon = async (what) => { const before = new Set(mobs(serv)); await cmd(`summon ${what}`); return mobs(serv).find((e) => !before.has(e)); };
    // ---- it strolls, on the ground, not all the time; stays out of the water
    await cmd(`fill -12 ${floor} 6 12 ${floor} 8 water`);
    const herd = [];
    for (let i = 0; i < 12; i++) herd.push(await summon(`cow ${i - 6}.5 ${on} -4.5`));
    const from = herd.map((e) => e.position.clone());
    let moving = 0, wet = 0;
    for (let i = 0; i < 1200; i++) { await step(serv); moving += herd.filter((e) => e.velocity.x || e.velocity.z).length; wet += herd.filter((e) => e.inWater).length; }
    const strolled = herd.filter((e, i) => e.position.distanceTo(from[i]) > 1).length;
    assert.ok(strolled >= 8 && moving / 12 / 1200 < 0.6 && wet === 0, `cows in a minute: ${strolled} of 12 strolled, ${Math.round(moving / 144)} % of the time, ${wet} ticks in the water`);
    assert.ok(herd.every((e) => Math.abs(e.position.y - on) < 0.01), 'all on the floor');
    assert.ok(sounds.includes('entity.cow.ambient') && sounds.includes('entity.cow.step'), `heard: ${[...new Set(sounds)]}`);
    // ---- hurt, it runs from who hurt it, with its own voice; killed, it leaves what a cow does
    const [cow, ...others] = herd;
    others.forEach((e) => e.destroy());
    await step(serv, 20);
    const far = cow.position.distanceTo(player.position);
    await cow.teleport(new Vec3(2.5, on, 0.5));
    await step(serv, 2);
    serv.hurt(cow, 1, { source: player, from: player.position, cause: 'player_attack' });
    await step(serv, 40);
    assert.ok(cow.position.distanceTo(new Vec3(2.5, on, 0.5)) > 3 && sounds.includes('entity.cow.hurt') && !sounds.includes('game.player.hurt'), `a cow hurt runs (${cow.position}, ${far})`);
    // ---- the floor under one that stands still dug: it falls at once
    const still = await summon(`sheep 14.5 ${on} -14.5 {NoAI:0b,Color:14b}`);
    still.ai = undefined;
    await step(serv, 30);
    assert.ok(still.rest, 'it stands still');
    await cmd(`setblock 14 ${floor} -15 air`);
    await step(serv, 4);
    assert.ok(still.position.y < on - 0.05, `its floor gone, it falls (${still.position})`);
    // ---- its colour is its wool's; its young ones grow up, leave nothing
    const items = () => Object.values(serv.entities).filter((e) => e.name === 'item' && e.item).map((e) => e.item.name);
    still.kill();
    await step(serv);
    assert.ok(items().includes('red_wool'), `a red sheep's wool: ${items()}`);
    const calf = await summon(`cow 3.5 ${on} 3.5 {Age:-30}`);
    const babyAt = mcData.entitiesByName.cow.metadataKeys.indexOf('baby');
    assert.ok(calf.age < 0 && calf.size.y < 1 && calf.metadata.some((m) => m.key === babyAt && m.value === true), 'a calf');
    await step(serv, 40);
    assert.ok(!(calf.age < 0) && calf.size.y > 1.3 && calf.metadata.some((m) => m.key === babyAt && m.value === false), 'a cow at last');
    const lamb = await summon(`mooshroom 6.5 ${on} 3.5 {Age:-6000}`), before = items().length;
    assert.equal(serv.entityToNbt(lamb).Age.value <= -5999, true, 'its age saved');
    lamb.kill();
    await step(serv);
    assert.equal(items().length, before, 'a young one leaves nothing');
    // ---- one from an egg or a bare /summon has a coat
    const flock = [];
    for (let i = 0; i < 60; i++) flock.push(await summon(`sheep 0.5 ${on} -10.5`));
    const colours = new Set(flock.map((e) => serv.entityToNbt(e).Color?.value));
    assert.ok(colours.size > 1 && [...colours].every((c) => [0, 6, 7, 8, 12, 15].includes(c)), `natural colours: ${[...colours]}`);
    // ---- a wolf hit strikes back
    const wolf = await summon(`wolf 3.5 ${on} -3.5`);
    player.gameMode = 0;
    serv.hurt(wolf, 1, { source: player, from: player.position, cause: 'player_attack' });
    assert.ok(wolf.ai.state.angryAt === player.id, 'a wolf hit is angry');
    await stop();
    return 'a stroll out of the water, a run from a blow, a fall, young ones that grow, coats, an angry wolf';
  },

  /** what each version's clients are told, written and read again as a guest's are */
  async versions() {
    const KINDS = { sheep: 'Color:11b', rabbit: 'RabbitType:5', wolf: 'variant:"minecraft:snowy"', fox: 'Type:"snow"', goat: 'HasLeftHorn:0b,IsScreamingGoat:1b', frog: 'variant:"minecraft:warm"', parrot: 'Variant:3', panda: 'MainGene:"brown",HiddenGene:"brown"', mooshroom: 'Type:"brown"', llama: 'Variant:2,Strength:3', cow: 'Age:-100', turtle: 'Age:-100', polar_bear: 'Age:-100', ocelot: 'Age:-100', armadillo: 'Age:-100' };
    const read = {};
    for (const version of ['1.21.4', '1.21.6', '1.20.6', '1.20.1', '1.19.4', '1.19.2', '1.18.2', '1.16.5', '1.12.2', '1.8.8']) {
      const { serv, bot, player, stop } = await h.start(path.join(scratch, `v${version}`), { gameMode: 1, version, 'max-view-distance': 2 }, (s) => s.stopTickInterval());
      const protocol = h.req('minecraft-protocol');
      const serializer = protocol.createSerializer({ state: 'play', isServer: true, version, customPackets: {} });
      const deserializer = protocol.createDeserializer({ state: 'play', isServer: false, version, customPackets: {}, noErrorLogging: true });
      const bad = [], told = {};
      for (const name of ['entity_metadata', 'spawn_entity', 'spawn_entity_living', 'entity_head_rotation', 'entity_look', 'sound_effect', 'named_sound_effect', 'entity_status', 'rel_entity_move'])
        bot._client.on(name, (params) => {
          if (params.entityId === player.id) return;
          try {
            const back = deserializer.parsePacketBuffer(serializer.createPacketBuffer({ name, params })).data.params;
            if (back.metadata) { assert.equal(back.metadata.length, params.metadata.length); for (const { key, value } of back.metadata) (told[back.entityId] ??= {})[key] = value?.value ?? value; }
          } catch (e) { bad.push(`${name} ${JSON.stringify(params, (k, v) => typeof v === 'bigint' ? String(v) : v)}: ${e.message}`); }
        });
      const all = [];
      for (const [kind, own] of Object.entries(KINDS)) {
        const type = serv.mcData.entitiesArray.find((e) => h.lib('modules/mobs.js').kindOf(e.name) === kind);
        if (!type) continue;
        const mob = serv.entityFromNbt(player.world, h.lib('snbt.js').parse(`{id:"${type.name}",Pos:[1.5d,5.0d,1.5d],${own}}`).value);
        assert.ok(mob, `${version}: a ${kind}`);
        all.push([kind, mob]);
      }
      await step(serv, 40);
      for (const [, mob] of all) serv.hurt(mob, 1, { cause: 'generic' });
      await step(serv, 10);
      await sleep(80);
      assert.ok(!bad.length, `${version}: packets its protocol does not write or read:\n${bad.slice(0, 5).join('\n')}`);
      read[version] = Object.fromEntries(all.map(([kind, mob]) => [kind, Object.values(told[mob.id] ?? {}).map((v) => v?.variantId ?? v)]));
      const before = (kind, since) => kind === since[0] && serv.mcData.version['<'](since[1]);
      assert.ok(Object.entries(read[version]).filter(([kind]) => !before(kind, ['wolf', '1.20.5']) && !before(kind, ['mooshroom', '1.14'])).every(([, v]) => v.length), `${version}: a coat or an age told of each (${JSON.stringify(read[version])})`);
      await stop();
    }
    return Object.entries(read).map(([v, kinds]) => `${v}: ${Object.keys(kinds).length} kinds`).join(', ');
  },

  /** 200 animals: a tick beside twenty of them, a tick far from all */
  async cost() {
    const { serv, player, stop } = await h.start(path.join(scratch, 'cost'), { gameMode: 1, 'max-view-distance': 8, 'view-distance': 8, 'simulation-distance': 8 }, (s) => s.stopTickInterval());
    await until('the land', () => Object.keys(player.loadedChunks).length >= 289, 30000);
    const timed = async (n = 300) => { const t = process.cpuUsage(); for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await new Promise((r) => setImmediate(r)); } const { user, system } = process.cpuUsage(t); return (user + system) / 1000 / n; };
    await timed(200);
    const none = await timed();
    const cow = mcData.entitiesByName.cow.id;
    for (let i = 0; i < 200; i++) serv.spawnMob(cow, player.world, new Vec3((i % 20) * 12 - 120 + 0.5, 5, Math.floor(i / 20) * 24 - 120 + 0.5));
    await timed(200);
    const all = await timed();
    await player.teleport(new Vec3(0.5, 150, 0.5));
    await timed(200);
    const asleep = await timed();
    await stop();
    const cost = [all - none, asleep - none].map((ms) => Math.max(0, ms).toFixed(2));
    assert.ok(all - none < 2 && asleep - none < 1, `a tick costs ${cost[0]} ms more with 200 cows, ${cost[1]} asleep`);
    return `200 cows: ${cost[0]} ms a tick beside them, ${cost[1]} ms when none is near (${none.toFixed(2)} without)`;
  }
};

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  if (args.includes('--vanilla')) return record();
  const only = arg('--only')?.split(',');
  // (the parts in three processes, side by side)
  if (!only) {
    const shares = [['land'], ['saves'], Object.keys(PARTS).filter((name) => !['land', 'saves'].includes(name))];
    const codes = await Promise.all(shares.map((share) => new Promise((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args, '--only', share.join()], { stdio: ['ignore', 'ignore', 'pipe'] });
      let text = '';
      child.stderr.on('data', (b) => { text += b; });
      child.once('close', (code) => { process.stderr.write(code ? text : text.split('\n').filter((line) => PARTS[line.split(':')[0]]).map((line) => `${line}\n`).join('')); resolve(code); });
    })));
    if (codes.some(Boolean)) throw new Error("Space Squid's animals are not the game's");
    return;
  }
  const failures = [];
  for (const [name, part] of Object.entries(PARTS)) {
    if (!only.includes(name)) continue;
    const t = Date.now();
    try { say(`${name}: ${await part()} (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) { failures.push(`${name}: ${e?.stack ?? e}`); say(`${name}: FAILS`); }
  }
  assert.deepEqual(failures, [], `Space Squid's animals are not the game's:\n${failures.join('\n')}`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => { clearInterval(keepAlive); fs.rmSync(scratch, { recursive: true, force: true }); process.exit(0); }, (e) => { console.error(e?.message ?? e); fs.rmSync(scratch, { recursive: true, force: true }); process.exit(1); });
