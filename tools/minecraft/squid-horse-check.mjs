#!/usr/bin/env node
// The browser's single player horses, donkeys and mules (Space Squid: @zardoy/flying-squid, Orthros' patch of it:
// dist/lib/living/, dist/lib/vehicles/driven.js) against the game's own, recorded on a vanilla 1.21.4 server
// (tools/minecraft/squid-horse-traces.json):
// - (scenarios) where a horse is after every tick — falls, slides, steps, water, lava, pushes, blows, the way it walks after a
//   golden carrot, back to its lead's holder, to its partner, to its mother —, equal to 1e-6;
// - (acts) what a player gets for the same packets: feeding, taming, saddle, armour, chest, the window and its clicks,
//   driving it, its jump, a fall, the place its rider gets off at, a lead and its fence, a name tag, an egg, a dispenser,
//   what it leaves — packets, sounds, the horse's own NBT, the player's hands;
// - (saves) the game's own horses read and written back the same, and what a vanilla server read of ours;
// - (born) a few thousand of each: what they are born with, against the game's own distribution;
// and apart from any trace: (lives) a world left riding and opened again, one of r23's, a rider lost or not, a second player's
// view, what a tick costs; (versions) the older ones, their packets written and read by each protocol.
//   node tools/minecraft/squid-horse-check.mjs <client tree> [--squid <copy>] [--only <name>,…] [--print]
//   node tools/minecraft/squid-horse-check.mjs <client tree> --vanilla [--port 27201] [--only …]   records the traces: a
//     scratch vanilla 1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1, its game stepped a tick at
//     a time
// --squid: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { FLOOR_Y, squidStage, vanillaStage } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--only', '--port', '--versions'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-horse-traces.json');
const scratch = `/tmp/orthros-scratch/squid-horse-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid') });
const { Vec3 } = h.req('vec3');
const snbt = h.req('flying-squid/dist/lib/snbt');
const Y = FLOOR_Y + 1;

// ================================================================================================ the scenarios
/** grazing, it stands still while its physics runs: nothing it chooses is in the way (50 ticks at most) */
const STILL = 'EatingHaystack:1b';
const SCENARIOS = {
  /** falls on what takes them its own way, from each height; their damage */
  async falls(d) {
    const under = ['stone', 'hay_block', 'slime_block', 'honey_block', 'red_bed', 'water', 'powder_snow', 'cobweb'];
    for (const [i, block] of under.entries()) {
      // (the water kept where it is)
      if (block === 'water') await d.cmd(`fill ${i * 3} ${Y} 0 ${3 + i * 3} ${Y} 3 stone`);
      if (block !== 'stone') await d.cmd(`fill ${1 + i * 3} ${Y} 1 ${2 + i * 3} ${Y} 2 ${block}`);
      await d.summon(`a${i}`, 'horse', 2 + i * 3, Y + 12 + i, 2, STILL);
    }
    for (const [i, up] of [2, 5, 7, 7.4, 9, 25].entries()) await d.summon(`b${i}`, i % 2 ? 'horse' : 'donkey', 2 + i * 4, Y + up, 8, STILL);
    await d.summon('foal', 'horse', 26, Y + 8, 8, `${STILL},Age:-2000`);
    await d.ticks(46);
  },
  /** sent along the ground: on each, up a slab, a stair, a block, against a fence and a wall, over an edge */
  async slides(d) {
    for (const [i, block] of ['stone', 'ice', 'blue_ice', 'slime_block', 'soul_sand', 'honey_block'].entries()) {
      await d.cmd(`fill 0 ${Y - 1} ${1 + i * 3} 31 ${Y - 1} ${2 + i * 3} ${block}`);
      await d.summon(`a${i}`, 'horse', 2, Y, 2 + i * 3, `${STILL},Motion:[0.9d,0d,0.02d]`);
    }
    for (const [i, block] of ['stone_slab', 'oak_stairs[facing=east]', 'stone', 'oak_fence', 'snow[layers=3]', 'white_carpet', 'chest'].entries()) {
      await d.cmd(`fill 4 ${Y} ${22 + i * 3} 6 ${Y} ${23 + i * 3} ${block}`);
      await d.summon(`b${i}`, i === 2 ? 'mule' : 'horse', 2, Y, 23 + i * 3, `${STILL},Motion:[1.4d,0d,0d]`);
    }
    await d.cmd(`fill 13 ${Y} 27 13 ${Y + 1} 30 stone`);
    await d.summon('foal', 'donkey', 11, Y, 29, `${STILL},Motion:[1d,0.42d,0.3d],Age:-20000`);
    await d.ticks(40);
  },
  /** in still and running water, at each depth, under a ceiling; a skeleton horse; in lava; out of the water over a bank */
  async fluids(d) {
    await d.cmd(`fill 0 ${Y} 0 31 ${Y + 3} 20 stone`);
    await d.cmd(`fill 1 ${Y} 1 6 ${Y + 2} 6 water`);
    for (let i = 0; i < 8; i++) await d.cmd(`fill ${8 + i} ${Y + 3} 1 ${8 + i} ${Y + 3} 2 water[level=${i}]`);
    await d.cmd(`fill 16 ${Y + 3} 1 20 ${Y + 3} 2 air`);
    await d.cmd(`fill 22 ${Y + 1} 1 26 ${Y + 3} 5 lava`);
    await d.summon('a', 'horse', 3, Y + 5, 3, STILL);
    await d.summon('b', 'skeleton_horse', 5.5, Y + 3, 5.5, `${STILL},Motion:[-0.3d,0d,0d]`);
    await d.step(1);
    await d.summon('c', 'horse', 10, Y + 3, 2, STILL);
    await d.summon('e', 'donkey', 24, Y + 5, 3, STILL);
    await d.summon('f', 'horse', 3, Y + 2.2, 5, `${STILL},Motion:[0d,0.1d,0.4d]`);
    await d.ticks(46);
  },
  /** pushed by each other, by a cart, against a block; pressed together */
  async pushes(d) {
    await d.summon('a', 'horse', 3, Y, 3, STILL);
    await d.summon('b', 'horse', 3.4, Y, 3.7, STILL);
    await d.summon('c', 'horse', 9, Y, 3, STILL);
    await d.summon('e', 'donkey', 9.9, Y, 3, `${STILL},Age:-3000`);
    await d.summon('f', 'mule', 10.5, Y, 3.6, STILL);
    await d.summon('g', 'horse', 17, Y, 3, STILL);
    await d.cmd(`summon minecart 17.6 ${Y} 3.3 {Tags:["m"]}`);
    await d.track('m');
    await d.ticks(40);
  },
  /** hurt: pushed back from where it comes, twice within half a second, by what burns, pricks and stings, dead */
  async blows(d) {
    await d.summon('a', 'horse', 4, Y, 4, STILL);
    await d.summon('b', 'horse', 10, Y, 4, `${STILL},body_armor_item:{id:"minecraft:diamond_horse_armor",count:1}`);
    await d.summon('c', 'donkey', 16, Y, 4, `${STILL},Health:3f`);
    await d.cmd(`setblock 22 ${Y} 4 cactus`);
    await d.cmd(`fill 26 ${Y - 1} 2 28 ${Y - 1} 6 magma_block`);
    await d.summon('e', 'horse', 27, Y, 4, STILL);
    await d.cmd(`setblock 4 ${Y} 12 campfire[lit=true]`);
    await d.summon('f', 'horse', 4.5, Y + 1, 12.5, STILL);
    await d.cmd(`fill 9 ${Y - 1} 11 12 ${Y - 1} 14 grass_block`);
    await d.cmd(`fill 9 ${Y} 11 12 ${Y} 14 sweet_berry_bush[age=3]`);
    await d.summon('g', 'horse', 10.5, Y, 12.5, `${STILL},Motion:[0.3d,0d,0d]`);
    await d.summon('i', 'zombie_horse', 20, Y, 12, STILL);
    await d.ticks(4);
    await d.cmd(`damage @e[tag=a,limit=1] 4 minecraft:mob_attack at 1 ${Y} 3`);
    await d.cmd(`damage @e[tag=b,limit=1] 10 minecraft:mob_attack at 12 ${Y} 9`);
    await d.cmd(`damage @e[tag=c,limit=1] 9 minecraft:mob_attack at 12 ${Y} 4`);
    await d.cmd('damage @e[tag=i,limit=1] 5 minecraft:magic');
    await d.ticks(5);
    await d.cmd(`damage @e[tag=a,limit=1] 3 minecraft:mob_attack at 1 ${Y} 3`);
    await d.cmd(`damage @e[tag=b,limit=1] 12.5 minecraft:mob_attack at 12 ${Y} 9`);
    // (hurt, one in three rears for 20 ticks, then runs)
    await d.ticks(12);
  },
  /** after a golden carrot: up steps, around a wall and a pond, through a gap, over a rail, a fence in the way */
  async tempted(d) {
    await d.player([4.5, Y, 20.5], 'golden_carrot');
    await d.cmd(`fill 2 ${Y} 8 9 ${Y + 1} 8 stone`);
    await d.cmd(`fill 0 ${Y} 14 4 ${Y} 14 oak_fence`);
    await d.cmd(`fill 5 ${Y} 14 7 ${Y} 16 stone`);
    await d.summon('a', 'horse', 5.5, Y, 11.5, '', { thinks: true });
    await d.ticks(60);
    await d.player([20.5, Y, 6.5], 'golden_carrot');
    await d.cmd(`fill 15 ${Y - 1} 9 25 ${Y - 1} 10 water`);
    await d.cmd(`fill 23 ${Y} 8 25 ${Y} 9 stone_slab`);
    await d.summon('b', 'donkey', 20.3, Y, 15.2, '', { thinks: true });
    await d.ticks(90);
  },
  /** tied to a fence: pulled back past six blocks, walking back within, around what is in the way */
  async led(d) {
    await d.cmd(`setblock 10 ${Y} 10 oak_fence`);
    await d.cmd(`fill 12 ${Y} 9 12 ${Y + 1} 11 stone`);
    await d.summon('a', 'horse', 15.8, Y, 10.5, `leash:[I;10,${Y},10]`, { thinks: true });
    await d.summon('b', 'mule', 10.5, Y, 19.3, `leash:[I;10,${Y},10]`, { thinks: true });
    await d.ticks(50);
  },
  /** two horses in love walk to each other: a foal between them, their age after it */
  async courting(d) {
    const loving = 'Tame:1b,InLove:600,Health:53f';
    await d.summon('a', 'horse', 5, Y, 5, loving, { thinks: true });
    await d.summon('b', 'donkey', 11.3, Y, 8.1, loving, { thinks: true });
    await d.ticks(70);
  },
  /** a foal after its mother, who stands still */
  async following(d) {
    await d.summon('a', 'horse', 14.5, Y, 6.5, 'NoAI:1b');
    await d.cmd(`fill 9 ${Y} 4 9 ${Y} 8 stone`);
    await d.summon('b', 'horse', 7.3, Y, 6.2, 'Age:-20000', { thinks: true });
    await d.ticks(60);
  }
};

// ================================================================================================ the two servers
const strip = (s) => String(s).replace(/^minecraft:/, '');
const num = (tag) => Number(tag?.value ?? 0);
const round = (v) => Number(Number(v).toFixed(6)) + 0;
/** a horse's NBT as a trace has it */
const FIELDS = ['x', 'y', 'z', 'motion x', 'motion y', 'motion z', 'yaw', 'on the ground', 'fall', 'health', 'air', 'fire', 'age', 'in love', 'its lead'];
const sampleOf = (nbt) => {
  if (!nbt) return null;
  const list = (k) => (nbt[k]?.value?.value ?? []).map(Number);
  return [...list('Pos'), ...list('Motion'), ((list('Rotation')[0] % 360) + 360) % 360, num(nbt.OnGround), num(nbt.FallDistance), num(nbt.Health), num(nbt.Air), num(nbt.Fire), num(nbt.Age), num(nbt.InLove), nbt.leash ? 1 : 0];
};
const sameTrace = (a, b, what) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [ta, ea] = a[i] ?? [], [tb, eb] = b[i] ?? [];
    if (ta !== tb) return `${what}: sample ${i}: ${ta} here, ${tb} in vanilla`;
    for (let j = 0; j < Math.max(ea.length, eb.length); j++) {
      const [x, y] = [ea[j], eb[j]];
      if (!x || !y) { if (!!x !== !!y) return `${what}: ${ta}, entity ${j}: ${x ? 'still there' : 'gone'}, vanilla: ${y ? 'still there' : 'gone'}`; continue; }
      for (let k = 0; k < y.length; k++)
        if (Math.abs(x[k] - y[k]) > (k === 6 ? 1e-3 : 1e-6)) return `${what}: ${ta}, entity ${j}, ${FIELDS[k]}: ${x[k]}, vanilla ${y[k]}`;
    }
  }
  return '';
};

/** Space Squid's: what is random in a mob's choices held — none strolls, looks about, neighs or heals */
async function squidDriver(name, ids = {}) {
  const stage = await squidStage(h, path.join(scratch, name));
  const { serv, player, errors, cmd, tick, stop } = stage;
  const { random } = Math;
  Math.random = () => 0.99993;
  const tracked = [], trace = [];
  const sample = (label) => trace.push([label, tracked.map((e) => sampleOf(e.removed || e.dead ? null : serv.vehicles.toNbt(e)))]);
  const run = async (c) => { const r = await cmd(c); if (r?.error && !/^commands\./.test(r.error)) errors.push(`${c}: ${r.error}`); };
  const d = {
    cmd: run,
    async track(tag) { const e = [...serv.horses.all, ...serv.vehicles.all].find((o) => (o.tags ?? new Set(o.savedNbt?.Tags?.value?.value)).has(tag)); assert.ok(e, `${name}: ${tag}`); tracked.push(e); },
    async summon(tag, kind, x, y, z, nbt, { thinks } = {}) {
      // (its goals are chosen every other tick, by its number in the world)
      if (thinks && ids[tag] !== undefined && (serv.entityMaxId + 1) % 2 !== ids[tag]) serv.entityMaxId++;
      await run(`summon ${kind} ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} {Tags:["${tag}"]${nbt ? `,${nbt}` : ''}}`);
      await d.track(tag);
      sample(tag);
    },
    async player(at, item) { player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1)); player.heldItemSlot = 0; await player.teleport(new Vec3(...at)); await sleep(20); },
    async step(n) { for (let i = 0; i < n; i++) await tick(); },
    async ticks(n) { for (let i = 0; i < n; i++) { await tick(); sample(i); } }
  };
  return { d, trace, errors, stop: async () => { Math.random = random; await sleep(20); await stop(); } };
}

async function vanillaDriver(server, registry) {
  const stage = await vanillaStage(h, server, registry);
  const { run, bot, step, stop } = stage;
  const seen = new Map();
  bot._client.on('spawn_entity', (p) => seen.set(p.objectUUID ?? p.entityUUID, p.entityId));
  const nbtOf = async (selector) => { const out = await run(`data get entity ${selector}`), at = out.indexOf('{'); return at < 0 ? undefined : snbt.parse(out.slice(at)).value; };
  const tracked = [], trace = [], ids = {};
  const sample = async (label) => { const all = []; for (const tag of tracked) all.push(sampleOf(await nbtOf(`@e[tag=${tag},limit=1]`))); trace.push([label, all]); };
  const uuidOf = (nbt) => nbt.UUID.value.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  await run('item replace entity Testeur hotbar.0 with air');
  await run('tp Testeur -2 11 6');
  const d = {
    cmd: async (c) => { const r = await run(c); if (/Unknown|Incorrect|Expected|Invalid|Unable/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
    async track(tag) { tracked.push(tag); },
    async summon(tag, kind, x, y, z, nbt, { thinks } = {}) {
      await d.cmd(`summon ${kind} ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} {Tags:["${tag}"]${nbt ? `,${nbt}` : ''}}`);
      tracked.push(tag);
      await sample(tag);
      if (thinks) {
        const uuid = uuidOf(await nbtOf(`@e[tag=${tag},limit=1]`));
        await until(`${tag} seen`, () => { stage.actions.look(0, 0); return seen.has(uuid); }, 10000);
        ids[tag] = seen.get(uuid) % 2;
      }
    },
    async player(at, item) { await run(`item replace entity Testeur hotbar.0 with ${item}`); await run(`tp Testeur ${at.join(' ')}`); await sleep(400); },
    async step(n) { for (let i = 0; i < n; i++) await step(); },
    async ticks(n) { for (let i = 0; i < n; i++) { await step(); await sample(i); } }
  };
  // (what is killed lies there for a second, and is still in the way)
  return { ...stage, d, trace, ids, stop: async () => { await run('kill @e[type=!player]'); await d.step(22); await stop(); } };
}

// ================================================================================================ the traces' file
const readTraces = () => (fs.existsSync(TRACES) ? JSON.parse(fs.readFileSync(TRACES, 'utf8')) : { version: '1.21.4', scenarios: {}, acts: {}, saves: {} });
/** kept small: of each sample, the numbers that changed, each as its difference where that is shorter to say */
const pack = (trace) => {
  let last = [];
  return trace.map(([label, all]) => {
    const now = all.map((e, i) => (e === null ? null : e.map((v, k) => (last[i]?.[k] === v ? '' : String(v))).join(' ').trimEnd()));
    last = all;
    return [label, ...now];
  });
};
const unpack = (packed) => {
  let last = [];
  return packed.map(([label, ...all]) => {
    const now = all.map((e, i) => { if (e === null) return null; const words = e.split(' '); return FIELDS.map((_, k) => (words[k] ? Number(words[k]) : last[i][k])); });
    last = now;
    return [label, now];
  });
};
const writeTraces = (all) => fs.writeFileSync(TRACES, `${JSON.stringify(all).replace(/\],\[/g, '],\n[').replace(/"(\w+)":\{/g, '\n"$1":{')}\n`);

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const only = arg('--only')?.split(',');
  const wanted = (n) => !only || only.includes(n);
  const recorded = readTraces();
  if (args.includes('--vanilla')) {
    const port = Number(arg('--port') ?? 27201);
    const server = await vanillaServer({ dir: path.join(scratch, 'vanilla'), port });
    server.port = port;
    const registry = h.req('prismarine-registry')('1.21.4');
    try {
      for (const name of Object.keys(SCENARIOS).filter(wanted)) {
        // (what a mob chooses by itself is random: recorded until two runs are the same)
        const runs = [];
        for (;;) {
          const { d, trace, ids, stop } = await vanillaDriver(server, registry);
          try { await SCENARIOS[name](d); } finally { await stop(); }
          const twin = runs.find((r) => JSON.stringify(r.ids) === JSON.stringify(ids) && !sameTrace(r.trace, trace, name));
          runs.push({ trace, ids });
          process.stderr.write(`vanilla ${name}: run ${runs.length}, ${trace.length} samples${twin ? ', twice the same' : runs.length > 1 ? `: ${sameTrace(runs.at(-2).trace, trace, 'other than the one before')}` : ''}\n`);
          if (twin) { recorded.scenarios[name] = { ids, trace: pack(trace) }; writeTraces(recorded); break; }
          assert.ok(runs.length < 16, `${name}: never twice the same`);
        }
      }
    } finally { await server.stopServer(); }
    return;
  }
  const failures = [];
  for (const name of Object.keys(SCENARIOS).filter(wanted)) {
    const { d, trace, errors, stop } = await squidDriver(name, recorded.scenarios[name]?.ids);
    try { await SCENARIOS[name](d); } finally { await stop(); }
    const theirs = recorded.scenarios[name] && unpack(recorded.scenarios[name].trace);
    const diff = theirs ? sameTrace(trace, theirs, name) : `${name}: no vanilla trace recorded`;
    if (errors.length) failures.push(`${name}: ${errors[0]}`);
    if (diff) failures.push(diff);
    process.stderr.write(`${name}: ${diff ? 'DIFFERS' : 'as vanilla'} (${trace.length} samples)\n`);
    if (args.includes('--print')) trace.forEach(([label, all], i) => process.stderr.write(`${label}\n${all.map((e, j) => `  ${j} ${e?.map(round).join(' ')}\n    ${theirs?.[i]?.[1][j]?.map(round).join(' ')}`).join('\n')}\n`));
  }
  assert.deepEqual(failures, [], `Space Squid's horses are not the game's:\n${failures.join('\n')}`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-horse-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  console.error(err);
  process.exit(1);
});
