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
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { inProcesses, loadSquid, sleep, until } from './squid-harness.mjs';
import { serverData } from './official-server.mjs';
import { FLOOR_Y, playerActions, squidStage, vanillaStage } from './vanilla-harness.mjs';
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
  /** pushed by a piston: up a block, a slab, onto a chest boat, against a wall; the piston taken back */
  async pistons(d) {
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 3 ${Y} ${z} piston[facing=east]`);
    await d.cmd(`fill 6 ${Y} 3 9 ${Y} 5 stone`);
    await d.summon('a', 'horse', 4.72, Y, 4.5, STILL);
    await d.cmd(`fill 6 ${Y} 9 9 ${Y} 11 stone_slab`);
    await d.summon('b', 'mule', 4.72, Y, 10.5, STILL);
    await d.summon('c', 'horse', 4.75, Y, 16.6, STILL);
    await d.cmd(`summon oak_chest_boat 6.4 ${Y} 16.5 {Tags:["boat"]}`);
    await d.track('boat');
    await d.cmd(`fill 6 ${Y} 21 6 ${Y + 1} 23 stone`);
    await d.summon('e', 'horse', 4.72, Y, 22.5, `${STILL},Age:-3000`);
    await d.ticks(3);
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 2 ${Y} ${z} redstone_block`);
    await d.ticks(12);
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 2 ${Y} ${z} air`);
    await d.ticks(6);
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
  /** killed, on their way: a second of dying each — falling, sliding, pushed, in the water —, a hurt one, one that was read so */
  async dying(d) {
    const dead = (n) => `UUID:[I;7,7,7,${n}]`;
    await d.cmd(`fill 20 ${Y} 1 26 ${Y + 2} 6 stone`);
    await d.cmd(`fill 21 ${Y} 2 25 ${Y + 2} 5 water`);
    await d.summon('a', 'horse', 4, Y + 9, 4, `${dead(1)},${STILL}`);
    await d.summon('b', 'donkey', 10, Y, 4, `${dead(2)},${STILL},Motion:[0.5d,0d,0.2d]`);
    await d.summon('c', 'horse', 4, Y, 12, `${dead(3)},${STILL},Tame:1b,SaddleItem:{id:"minecraft:saddle",count:1}`);
    await d.summon('e', 'horse', 4.6, Y, 12.4, `${dead(4)},${STILL}`);
    await d.summon('f', 'mule', 23, Y + 1.5, 3.5, `${dead(5)},${STILL},Motion:[0.2d,0d,0d]`);
    await d.summon('g', 'horse', 12, Y, 12, `${dead(6)},${STILL},Health:0f,DeathTime:12s,Motion:[0.3d,0d,0d]`);
    await d.ticks(2);
    await d.cmd('kill @e[tag=a]');
    await d.cmd('kill @e[tag=b]');
    await d.cmd('damage @e[tag=c,limit=1] 80 minecraft:magic');
    await d.cmd('kill @e[tag=f]');
    await d.ticks(24);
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

// ================================================================================================ the acts
/** what a player does to a horse at 8 Y 8, and what comes of it: `d.note(label)` keeps the packets since the last one, the
 * horse's NBT, the player's hand; NoAI unless something depends on it */
const TAME = 'Tame:1b,NoAI:1b';
const FULL = 'Health:53f';
const SADDLE = 'SaddleItem:{id:"minecraft:saddle",count:1}';
const ACTS = {
  /** each food, and what is none, to a hurt horse, a wild one, a tame one, a foal */
  async feeding(d) {
    for (const [name, nbt] of [['wild', 'Health:20f,NoAI:1b'], ['tame and well', `${TAME},${FULL}`], ['tame and hurt', `${TAME},Health:20f,Temper:97`], ['foal', `${FULL},Age:-6000,NoAI:1b`], ['wild and full of temper', `${FULL},Temper:100,NoAI:1b`]]) {
      for (const food of ['wheat', 'sugar', 'hay_block', 'apple', 'golden_carrot', 'golden_apple', 'enchanted_golden_apple', 'carrot']) {
        await d.horse('horse', nbt);
        await d.hold(food, 3);
        await d.click();
        await d.note(`${food}, ${name}`);
      }
    }
    // (in love twice, creative hands, a donkey, a skeleton horse)
    await d.horse('horse', `${TAME},${FULL}`);
    await d.hold('golden_apple', 3);
    await d.click();
    await d.click();
    await d.note('twice');
    await d.mode('creative');
    await d.horse('donkey', `${TAME},Health:10f`);
    await d.hold('hay_block', 3);
    await d.click();
    await d.note('a donkey, creative');
    await d.mode('survival');
    await d.horse('zombie_horse', 'NoAI:1b,Health:5f');
    await d.hold('apple', 3);
    await d.click();
    await d.note('a zombie horse');
  },
  /** what else is in the hand: a saddle, armour, a chest, a stone, a name tag, an egg; on each kind */
  async gear(d) {
    for (const [kind, nbt] of [['horse', TAME], ['horse', 'NoAI:1b'], ['horse', `${TAME},Age:-600`], ['donkey', TAME], ['mule', TAME], ['skeleton_horse', TAME], ['zombie_horse', 'NoAI:1b']]) {
      for (const item of ['saddle', 'iron_horse_armor', 'chest', 'stone', 'name_tag', `${kind}_spawn_egg`]) {
        await d.horse(kind, `${nbt},${kind.includes('_') ? 'Health:15f' : FULL}`);
        await d.hold(item, /saddle|armor/.test(item) ? 1 : 2);
        await d.click();
        await d.note(`${item} on a ${kind} (${nbt})`);
        await d.off();
      }
    }
    // (once it has them already)
    await d.horse('horse', `${TAME},${FULL},${SADDLE},body_armor_item:{id:"minecraft:leather_horse_armor",count:1}`);
    for (const item of ['saddle', 'diamond_horse_armor']) {
      await d.hold(item, 1);
      await d.click();
      await d.note(`${item} again`);
      await d.off();
    }
    await d.hold('name_tag[custom_name=\'"Tornade"\']', 2, 'name_tag', 'Tornade');
    await d.click();
    await d.note('named');
  },
  /** its window: sneaking and clicking, from its back; each click in it */
  async window(d) {
    const items = 'Items:[{Slot:0b,id:"minecraft:stone",count:5},{Slot:14b,id:"minecraft:dirt",count:64}]';
    for (const [kind, nbt] of [['horse', TAME], ['horse', 'NoAI:1b'], ['horse', `${TAME},Age:-100`], ['donkey', `${TAME},${SADDLE}`], ['donkey', `${TAME},ChestedHorse:1b,${items}`], ['skeleton_horse', TAME]]) {
      await d.horse(kind, nbt);
      await d.hold('air');
      await d.click({ sneaking: true });
      await d.note(`a ${kind}'s (${nbt})`, { window: true });
      await d.off();
      await d.shut();
    }
    // ---- a horse's two slots
    await d.horse('horse', TAME);
    await d.give({ 0: ['saddle', 1], 1: ['golden_horse_armor', 1], 2: ['stone', 32], 9: ['saddle', 1], 10: ['diamond_horse_armor', 1], 11: ['stone', 40] });
    await d.click({ sneaking: true });
    // (its window: 0 the saddle, 1 the armour, then the inventory 2-28 and the hotbar 29-37)
    for (const [label, slot, button, mode] of [['a stone taken', 31, 0, 0], ['put on the saddle\'s slot', 0, 0, 0], ['back', 31, 0, 0], ['a saddle taken', 29, 0, 0], ['on the armour\'s', 1, 0, 0], ['on its own', 0, 0, 0],
      ['another by shift', 2, 0, 1], ['an armour by shift', 3, 0, 1], ['another by its key', 1, 1, 2], ['taken off by shift', 1, 0, 1], ['stones by shift', 4, 0, 1], ['stones back', 31, 0, 1], ['the saddle thrown', 0, 1, 4]]) {
      await d.press(slot, button, mode);
      await d.note(label, { inventory: true });
    }
    await d.shut();
    // ---- a mule's chest
    await d.horse('mule', `${TAME},ChestedHorse:1b,${items}`);
    await d.give({ 0: ['saddle', 1], 1: ['iron_horse_armor', 1], 9: ['stone', 64] });
    await d.click({ sneaking: true });
    // (2-16 its chest, 17-43 the inventory, 44-52 the hotbar)
    for (const [label, slot, button, mode] of [['stones by shift', 17, 0, 1], ['an armour by shift', 45, 0, 1], ['a saddle by shift', 44, 0, 1], ['half the dirt', 16, 1, 0], ['on the saddle', 0, 0, 0], ['in the chest', 5, 0, 0], ['the dirt out by shift', 5, 0, 1]]) {
      await d.press(slot, button, mode);
      await d.note(label, { inventory: true });
    }
    await d.shut();
  },
  /** what is left of each, killed by nobody and by a player */
  async leaving(d) {
    const chest = 'ChestedHorse:1b,Items:[{Slot:3b,id:"minecraft:stone",count:5}]';
    const armor = 'body_armor_item:{id:"minecraft:iron_horse_armor",count:1},body_armor_drop_chance:2f';
    for (const [kind, nbt] of [['horse', `${SADDLE},${armor}`], ['horse', 'body_armor_item:{id:"minecraft:iron_horse_armor",count:1}'], ['donkey', `${SADDLE},${chest}`], ['mule', `Age:-400,${SADDLE},${chest}`], ['skeleton_horse', SADDLE]]) {
      for (const rule of [true, false]) {
        await d.hold('air');
        await d.cmd(`gamerule doMobLoot ${rule}`);
        await d.horse(kind, `${TAME},${nbt}`);
        // (out of reach of what it leaves)
        await d.stand([8, Y, 16]);
        await d.cmd('kill @e[tag=h]');
        await d.note(`a ${kind} (${nbt})${rule ? '' : ', doMobLoot off'}`, { lying: ['leather', 'bone'] });
        await d.step(22);
        await d.clearItems();
      }
    }
    await d.cmd('gamerule doMobLoot true');
  },
  /** what is told of a horse that dies, its rider on it, still driving: until it is gone, a second later */
  async dying(d) {
    d.departures();
    for (const [kind, nbt, rides] of [['horse', `${TAME},${SADDLE}`, true], ['skeleton_horse', TAME, false], ['donkey', `${TAME},ChestedHorse:1b`, true]]) {
      await d.horse(kind, nbt);
      await d.hold('air');
      if (rides) await d.mount();
      else await d.stand([8.5, Y, 16.5]);
      await d.cmd('kill @e[tag=h]');
      // (the vanilla server's frozen game goes on for a horse a player is on: its last second is counted by the scenario)
      for (const n of [1, 3, 25]) {
        await d.step(n);
        if (rides) await d.drive(8.2, Y, 8.1, 0, 0, true);
        await d.heard(`a ${kind}, ${n} more`);
      }
      await d.clearItems();
    }
  },
  /** sent elsewhere with its rider, whose client says where it believes it is every tick: straight up, near, far, to another
   * world and back */
  async sent(d) {
    await d.horse('horse', `${TAME},${SADDLE},NoGravity:1b`);
    await d.hold('air');
    await d.mount();
    await d.rides(3);
    for (const to of [`8.5 ${Y + 30} 8.5`, `8.5 ${Y} 12.5`, `28.5 ${Y + 3} 28.5 90 20`, `8.5 ${Y} 8.5`]) {
      await d.cmd(`tp @e[tag=h,limit=1] ${to}`);
      await d.rides(4);
      await d.where(`to ${to}`, false);
    }
    // (over its roof)
    await d.cmd('execute in minecraft:the_nether run tp @e[tag=h,limit=1] 8.5 200 8.5');
    await d.arrive();
    await d.rides(4);
    await d.where('to the Nether', false);
    await d.cmd(`execute in minecraft:overworld run tp @e[tag=h,limit=1] 8.5 ${Y + 2} 8.5`);
    await d.arrive();
    await d.rides(4);
    await d.where('back', false);
    // (one tied to a fence, sent to another world: its fence is not there, its lead falls)
    await d.cmd(`setblock 11 ${Y} 8 oak_fence`);
    await d.horse('horse', `${TAME},NoAI:1b,leash:[I;11,${Y},8]`);
    await d.note('tied', {});
    await d.cmd('execute in minecraft:the_nether run tp @e[tag=h,limit=1] 8.5 200 8.5');
    await d.cmd('execute in minecraft:the_nether run tp Testeur 8.5 200 10.5');
    await d.arrive();
    await d.step(4);
    await d.led('tied, sent to the Nether');
  },
  /** under the water: a horse throws its rider off, a skeleton horse does not; its jump there */
  async sunk(d) {
    await d.cmd(`fill 5 ${Y} 5 11 ${Y + 5} 11 glass`);
    await d.cmd(`fill 6 ${Y} 6 10 ${Y + 5} 10 water`);
    for (const kind of ['horse', 'donkey', 'mule', 'zombie_horse', 'skeleton_horse']) {
      await d.horse(kind, `${TAME},${SADDLE},${kind.includes('_') ? 'Health:15f' : FULL}`, [8.5, Y, 8.5]);
      await d.hold('air');
      await d.mount();
      await d.jump(80);
      await d.note(`on a ${kind}`);
      await d.where(`on a ${kind}, where`);
      await d.off();
    }
  },
  /** a lead: put on, tied to a fence, untied, given back, a mob that takes none, a fence gone; a cow too */
  async leads(d) {
    await d.cmd(`setblock 11 ${Y} 8 oak_fence`);
    for (const kind of ['horse', 'cow', 'villager', 'zombie_horse']) {
      await d.horse(kind, 'NoAI:1b');
      await d.hold('lead', 2);
      await d.click();
      await d.note(`on a ${kind}`);
      if (kind === 'villager') { await d.shut(); continue; }
      await d.useOn([11, Y, 8]);
      await d.note('tied');
      await d.clickKnot();
      await d.note('untied', { lying: [] });
      await d.step(2);
      await d.note('free', { lying: [] });
      await d.clearItems();
    }
    await d.horse('horse', 'NoAI:1b');
    await d.hold('lead', 1);
    await d.click();
    await d.click();
    await d.note('let go', { lying: [] });
    await d.clearItems();
    await d.hold('lead', 1);
    await d.click();
    await d.useOn([11, Y, 8]);
    await d.cmd(`setblock 11 ${Y} 8 air`);
    await d.step(104);
    await d.note('its fence gone', { lying: [] });
  },
  /** where its rider sits and gets off, on each side of what is around */
  async dismounts(d) {
    // (its right side first — x 7, facing south —, a pose after the other; on what is there up to three quarters of a block over it)
    const both = (y0, y1, block) => [`fill 7 ${y0} 7 7 ${y1} 9 ${block}`, `fill 9 ${y0} 7 9 ${y1} 9 ${block}`];
    const around = [[], ['fill 7 11 7 7 12 9 stone'], ['fill 7 11 7 7 11 9 stone'], ['fill 7 11 7 7 11 9 stone_slab'], ['fill 7 10 7 7 10 9 air'], both(11, 13, 'stone'), ['fill 7 12 7 7 12 9 stone'],
      both(12, 14, 'stone'), ['fill 7 11 7 7 11 9 oak_fence'], ['fill 7 11 7 7 11 9 ladder[facing=west]', 'fill 9 11 7 9 11 9 snow[layers=3]'], [...both(11, 11, 'oak_fence'), ...both(10, 10, 'air')]];
    for (const [i, cmds] of around.entries()) {
      for (const yaw of [0, 57]) {
        for (const c of cmds) await d.cmd(c);
        await d.horse(i % 2 ? 'donkey' : 'horse', `${TAME},Rotation:[${yaw}f,0f]${i % 3 === 2 ? ',Age:0' : ''}`);
        await d.hold('air');
        await d.mount();
        await d.where(`on it, ${i} ${yaw}`);
        await d.off();
        await d.where(`off it, ${i} ${yaw}`);
        await d.cmd('fill 5 10 5 11 10 11 stone');
        await d.cmd('fill 5 11 5 11 14 11 air');
      }
    }
  },
  /** driven by its rider: moves taken, a wall, too far; the jump, a fall that hurts both; its window from its back */
  async driving(d) {
    await d.cmd('fill 14 11 4 14 13 12 stone');
    await d.cmd('fill 10 11 14 13 11 16 stone');
    await d.horse('horse', `${TAME},${SADDLE},${FULL}`);
    await d.hold('air');
    await d.mount();
    await d.note('on it');
    for (const [label, ...to] of [['a step', 8.4, Y, 8.2, 30, 10, true], ['another', 9, Y, 8.4, 60, -20, true], ['up', 9.4, Y + 0.6, 8.4, 90, 0, false], ['down', 9.8, Y, 8.4, 90, 0, true],
      ['through the wall', 16, Y, 8.4, 90, 0, true], ['into it', 13.6, Y, 8.4, 90, 0, true], ['against it', 13.3, Y, 8.4, 90, 0, true], ['under the floor', 13.2, Y - 1, 8.4, 90, 0, true], ['on a block', 12, Y + 1, 15, 0, 0, true]]) {
      await d.drive(...to);
      await d.where(label);
    }
    await d.jump(100);
    await d.note('a jump');
    await d.jump(0);
    await d.note('no jump');
    await d.drive(8, Y, 8, 0, 0, true);
    for (let up = 2; up <= 14; up += 2) await d.drive(8, Y + up, 8, 0, 0, false);
    for (let up = 11; up > 0; up -= 3) await d.drive(8, Y + up, 8, 0, 0, false);
    await d.drive(8, Y, 8, 0, 0, true);
    await d.note('a fall of 14 blocks', { player: true });
    await d.inventory();
    await d.note('its window from its back', { window: true });
    await d.shut();
    await d.off();
  },
  /** its rider up and back with it as it rears, at a jump (one with NoAI does not) */
  async rearing(d) {
    for (const [kind, yaw] of [['horse', 0], ['donkey', 57]]) {
      await d.horse(kind, `Tame:1b,${SADDLE}`);
      await d.hold('air');
      await d.mount();
      await d.look(yaw);
      await d.drive(8, Y, 8, yaw, 0, true);
      await d.sits(`on a ${kind}`);
      await d.jump(100);
      await d.later(8, 'as it rears');
      await d.later(26, 'on its four feet again');
      await d.off();
    }
  },
  /** a dispenser's saddle, armour and chest */
  async dispensed(d) {
    await d.cmd(`setblock 6 ${Y} 8 dispenser[facing=east]`);
    for (const [kind, item] of [['horse', 'saddle'], ['horse', 'diamond_horse_armor'], ['donkey', 'chest'], ['horse', 'chest'], ['mule', 'golden_horse_armor']]) {
      for (const nbt of [TAME, 'NoAI:1b']) {
        await d.horse(kind, nbt, [7.6, Y, 8.5]);
        await d.cmd(`item replace block 6 ${Y} 8 container.0 with ${item}`);
        await d.cmd(`setblock 6 ${Y + 1} 8 redstone_block`);
        await d.step(6);
        await d.note(`${item} for a ${kind} (${nbt})`, { lying: [] });
        await d.cmd(`setblock 6 ${Y + 1} 8 air`);
        await d.clearItems();
      }
    }
  },
  /** its egg on what is there: the floor, a slab, a carpet, a wall's side, grass; one that says more, named; a cow's */
  async eggs(d) {
    await d.stand([8, Y, 11]);
    for (const [block, face = 1] of [['air'], ['stone_slab'], ['white_carpet'], ['short_grass'], ['stone', 3], ['stone']]) {
      await d.cmd(`setblock 8 ${Y} 8 ${block}`);
      await d.hold('horse_spawn_egg', 2);
      await d.useOn([8, block === 'air' ? Y - 1 : Y, 8], { face });
      await d.note(`on ${block}, face ${face}`, { births: true });
      await d.cmd('kill @e[type=horse]', true);
      await d.cmd(`setblock 8 ${Y} 8 air`);
      await d.step(22);
      await d.clearItems();
    }
    await d.hold('cow_spawn_egg', 1);
    await d.useOn([8, Y - 1, 8]);
    await d.note('a cow\'s', { births: true });
    await d.hold('horse_spawn_egg[entity_data={id:"minecraft:mule",Tame:1b,NoAI:1b,Tags:["h"],Health:7f},custom_name=\'"Tornade"\']', 1);
    await d.useOn([6, Y - 1, 8]);
    await d.note('a mule\'s, its data and its name', { births: true });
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
  const sample = (label) => trace.push([label, tracked.map((e) => sampleOf(e.removed || (e.dead && !e.savedUuid?.startsWith('00000007')) ? null : serv.vehicles.toNbt(e)))]);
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

async function vanillaDriver(server, registry, name) {
  const stage = await vanillaStage(h, server, registry);
  const { run, bot, step, stop } = stage;
  const seen = new Map();
  bot._client.on('spawn_entity', (p) => seen.set(p.objectUUID ?? p.entityUUID, p.entityId));
  const nbtOf = async (selector) => { const out = await run(`data get entity ${selector}`), at = out.indexOf('{'); return at < 0 ? undefined : snbt.parse(out.slice(at)).value; };
  const tracked = [], trace = [], ids = {};
  // (a selector finds nobody who is dying: by its UUID there)
  const nameOf = new Map();
  const sample = async (label) => { const all = []; for (const tag of tracked) all.push(sampleOf(await nbtOf(nameOf.get(tag) ?? `@e[tag=${tag},limit=1]`))); trace.push([label, all]); };
  const uuidOf = (nbt) => nbt.UUID.value.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  await run('item replace entity Testeur hotbar.0 with air');
  await run('tp Testeur -2 11 6');
  const d = {
    cmd: async (c) => { const r = await run(c); if (/Unknown|Incorrect|Expected|Invalid|Unable/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
    async track(tag) { tracked.push(tag); },
    async summon(tag, kind, x, y, z, nbt, { thinks } = {}) {
      await d.cmd(`summon ${kind} ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} {Tags:["${tag}"]${nbt ? `,${nbt}` : ''}}`);
      tracked.push(tag);
      if (nbt?.includes('UUID:')) nameOf.set(tag, uuidOf(snbt.parse(`{${nbt}}`).value));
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

// ------------------------------------------------------------------------------------------------ an act's two players
/** what the packets say of the horse and of what came with it, as text, in no order: the ids named, what is random left out
 * (pitches, the sounds it makes by itself, a foal's health and coat) */
const recorder = (bot, soundName) => {
  const got = [], births = [], named = new Map(), registry = h.req('prismarine-registry')('1.21.4');
  const who = (id) => (id === bot.entity?.id ? 'player' : named.get(id) ?? (id ? 'another' : 'nobody'));
  let data = new Map();
  const c = bot._client;
  const say = (text) => got.push(text);
  const items = (all) => all.map((i) => (i?.itemCount ? `${i.itemCount} ${registry.items[i.itemId].name}` : '-')).join(' ').replace(/( -)+$/, '');
  const win = { id: 0, stateId: 0, horse: undefined };
  c.on('spawn_entity', (p) => { const { name } = registry.entities[p.type]; named.set(p.entityId, name); if (/horse|mule|cow/.test(name)) births.push(`a ${name} at ${[p.x, p.y, p.z].map(round).join(' ')}`); if (name !== 'experience_orb' && name !== 'item') say(`spawn ${name}`); });
  c.on('entity_metadata', (p) => { if (/horse|donkey|mule/.test(named.get(p.entityId))) for (const { key, value } of p.metadata) if (key !== 1 && key !== 6 && (p.entityId === win.horse || (key !== 9 && key !== 18))) data.set(`${named.get(p.entityId)} ${key}`, typeof value === 'object' && value ? JSON.stringify(value.value ?? value) : typeof value === 'number' ? Number(value.toFixed(3)) : value); });
  c.on('entity_status', (p) => { if (named.has(p.entityId)) say(`status ${p.entityStatus}`); });
  c.on('damage_event', (p) => { if (named.has(p.entityId)) say(`hurt: the ${who(p.entityId)}`); });
  c.on('entity_destroy', (p) => { for (const id of p.entityIds) if (win.departures && /horse|donkey|mule/.test(named.get(id))) say(`gone: the ${who(id)}`); });
  // (where its rider's client has the horse it drives)
  for (const name of ['vehicle_move', 'entity_teleport']) c.on(name, (p) => { if (name === 'vehicle_move' || p.entityId === win.horse) win.drives = { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, onGround: true }; });
  c.on('entity_equipment', (p) => { if (named.has(p.entityId)) for (const { slot, item } of p.equipments) say(`wears ${slot}: ${items([item]) || 'nothing'}`); });
  c.on('attach_entity', (p) => say(`led by ${who(p.vehicleId)}`));
  c.on('set_passengers', (p) => say(`riders ${p.passengers.map(who).join()}`));
  c.on('vehicle_move', (p) => say(`put back at ${[p.x, p.y, p.z].map(round).join(' ')}`));
  c.on('sound_effect', (p) => { const name = soundName(p.sound); if (!/ambient|step|fall$|item\.pickup|villager|player\.hurt/.test(name)) say(`sound ${name} ${Number(p.volume.toFixed(3))} ${p.soundCategory}`); });
  c.on('open_window', (p) => { win.id = p.windowId; say(`window ${p.inventoryType}`); });
  c.on('open_horse_window', (p) => { win.id = p.windowId; win.content = undefined; say(`window of the ${who(p.entityId)}, ${p.nbSlots} columns`); });
  c.on('window_items', (p) => { win.stateId = p.stateId; if (p.windowId === win.id) win.content = `${items(p.items.slice(0, -36))} | ${items(p.items.slice(-36))} | ${items([p.carriedItem])}`; });
  c.on('set_slot', (p) => { if (p.windowId === win.id) win.stateId = p.stateId; });
  return {
    win, named, births: () => births.splice(0),
    take() { const all = [...new Set(got.splice(0))].sort(); for (const [key, value] of data) all.push(`data ${key}: ${value}`); data = new Map(); return all; },
    clear() { got.length = 0; data = new Map(); }
  };
};
/** a horse's NBT in a few words */
const wordsOf = (nbt) => {
  if (!nbt) return 'none';
  const stack = (tag) => (tag?.value?.id ? `${tag.value.count?.value ?? 1} ${strip(tag.value.id.value)}` : undefined);
  const words = {
    health: round(num(nbt.Health)), age: num(nbt.Age), love: num(nbt.InLove), temper: num(nbt.Temper), tame: num(nbt.Tame), owner: nbt.Owner ? 1 : 0, saddle: stack(nbt.SaddleItem), armor: stack(nbt.body_armor_item),
    chance: nbt.body_armor_drop_chance && round(num(nbt.body_armor_drop_chance)), chested: nbt.ChestedHorse && num(nbt.ChestedHorse), items: nbt.Items?.value?.value?.map((i) => `${i.Slot.value}: ${stack({ value: i })}`).join(', '),
    eating: num(nbt.EatingHaystack), led: nbt.leash?.type === 'intArray' ? [...nbt.leash.value].join(' ') : nbt.leash ? 'somebody' : undefined, name: nbt.CustomName?.value, kept: num(nbt.PersistenceRequired)
  };
  return Object.entries(words).filter(([, v]) => v !== undefined && v !== '' && v !== 0).map(([k, v]) => `${k} ${v}`).join(', ');
};
const inventoryWords = (list) => (list ?? []).map((i) => `${num(i.Slot)}: ${num(i.count)} ${strip(i.id.value)}`).sort().join(', ');
const placeWords = (nbt) => (nbt?.Pos?.value?.value ?? []).map((v) => round(Number(v))).join(' ');
/** the act's own `d`, over what differs between the two servers (`on`) */
const actor = (bot, rec, on) => {
  const notes = [];
  const c = bot._client;
  const at = [8, Y, 8];
  const click = (id, { sneaking = false, hand = 0 } = {}) => c.write('use_entity', { target: id, mouse: 0, hand, sneaking });
  const action = (actionId, jumpBoost = 0) => c.write('entity_action', { entityId: bot.entity.id, actionId, jumpBoost });
  const horse = async () => { const nbt = await on.horse(); return nbt; };
  const d = {
    notes, cmd: on.cmd, step: on.step, stand: on.stand,
    async horse(kind, nbt, place = at) {
      await on.cmd('execute as @e[tag=h] run tp @s 1000 300 1000', true);
      await on.cmd(`summon ${kind} ${place.join(' ')} {Tags:["h"]${nbt ? `,${nbt}` : ''}}`);
      await on.stand([place[0], Y, place[2] + 2]);
      d.id = rec.win.horse = await on.idOf('h');
      rec.win.drives = undefined;
      await on.step(3);
      rec.clear();
    },
    mode: (mode) => on.cmd(`gamemode ${mode}`),
    hold: on.hold, give: on.give, clearItems: () => on.cmd('kill @e[type=item]', true),
    async click(options) { click(d.id, options); await on.wait(); },
    async clickKnot() { click([...rec.named].filter(([, name]) => name === 'leash_knot').at(-1)[0]); await on.wait(); },
    async useOn(pos, options) { await on.useOn(pos, options); await on.wait(); },
    async note(label, { lying, inventory, player, window, births } = {}) {
      await on.step(3);
      await on.wait();
      const said = rec.take().join('; '), born = rec.births();
      // (what is born: where; the rest of it is drawn, checked with the births)
      const note = [label, wordsOf(await horse()), births ? `born: ${born.join(', ')}` : said, await on.hand()];
      if (lying) note.push(`on the ground: ${(await on.lying()).map((w) => (lying.some((n) => w.endsWith(` ${n}`)) ? w.replace(/^\d+/, 'some') : w)).filter((w) => !w.startsWith('some')).join(', ')}`);
      if (window) note.push(`in it: ${rec.win.content}`);
      if (inventory) note.push(inventoryWords(await on.inventory()));
      if (player) note.push(`the player: ${round(await on.health())}`);
      notes.push(note.filter(Boolean));
    },
    // (`refused`: the moves sent back told; how many depends on when a packet comes)
    async where(label, refused = true) { await on.wait(); const nbt = await horse(); notes.push([label, `the horse at ${placeWords(nbt)}, yaw ${round(Number(nbt.Rotation.value.value[0]))}, the player at ${await on.place()}${(await on.health()) < 20 ? `, his health ${round(await on.health())}` : ''}`, rec.take().filter((w) => refused && /put back/.test(w)).join('; ')].filter(Boolean)); },
    async mount() { click(d.id); await on.wait(); await on.tick(4); },
    async off() { action('start_sneaking'); await on.wait(); await on.tick(4); action('stop_sneaking'); await on.wait(); await on.tick(2); },
    async drive(x, y, z, yaw, pitch, onGround) { c.write('vehicle_move', { x, y, z, yaw, pitch, onGround }); await on.wait(); await on.tick(2); },
    /** its rider's client says every tick where it has it */
    async rides(n) {
      if (!rec.win.drives) { const nbt = await horse(), [x, y, z] = nbt.Pos.value.value.map(Number), [yaw, pitch] = nbt.Rotation.value.value.map(Number); rec.win.drives = { x, y, z, yaw, pitch, onGround: true }; }
      for (let i = 0; i < n; i++) { c.write('vehicle_move', { ...rec.win.drives }); await on.tick(1); }
      await on.wait();
      await on.tick(1);
      await on.wait();
    },
    /** in another world with it: the horse is another there */
    async arrive() { await on.arrive(); d.id = rec.win.horse = await on.idOf('h'); },
    departures() { rec.win.departures = true; },
    /** what was told, and where the player is */
    async heard(label) { await on.wait(); notes.push([label, rec.take().join('; '), `the player at ${await on.place()}`]); },
    /** whether it is led, and the leads on the ground, wherever it is */
    async led(label) { const nbt = await horse(); notes.push([label, nbt?.leash ? 'led' : 'free', `${(await on.lying()).filter((w) => / lead$/.test(w)).join() || 'no lead'} on the ground`]); },
    async jump(power) { action('start_riding_jump', power); await on.wait(); },
    async look(yaw) { c.write('look', { yaw, pitch: 0, flags: { onGround: false, hasHorizontalCollision: false } }); await on.tick(2); await on.wait(); },
    async later(n, label) { await on.tick(n); await d.sits(label); },
    /** where the player really is (a passenger's Pos, which `where` reads, has its vehicle's x and z: Entity.saveWithoutId) */
    async sits(label) { await on.wait(); notes.push([label, `the horse at ${placeWords(await horse())}, the player at ${await on.seat()}`]); },
    async inventory() { action('open_inventory'); await on.wait(); },
    async press(slot, mouseButton, mode) { await until('its window open', () => rec.win.id && rec.win.content); c.write('window_click', { windowId: rec.win.id, stateId: rec.win.stateId, slot, mouseButton, mode, changedSlots: [], cursorItem: { itemCount: 0 } }); await on.wait(); },
    async shut() { if (rec.win.id) c.write('close_window', { windowId: rec.win.id }); rec.win.id = 0; await on.wait(); }
  };
  return d;
};
async function squidActor(name) {
  const { perform, consoleSource } = h.req('flying-squid/dist/lib/commands/source');
  const stage = await squidStage(h, path.join(scratch, `act-${name}`), { gameMode: 0 });
  const { serv, bot, player, tick, actions, stop, errors } = stage;
  // (a player as any on the vanilla server, not the one whose world it is: "moved too quickly!")
  serv.worldOwner = '';
  const rec = recorder(bot, (sound) => sound.data?.soundName ?? '');
  const run = async (c, quiet) => { const r = await stage.cmd(c); if (r?.error && !quiet && !/^commands\.(fill|setblock)\.failed/.test(r.error)) errors.push(`${c}: ${r.error}`); await sleep(0); };
  const tagged = (tag) => Object.values(serv.entities).filter((e) => (e.tags ?? new Set(e.savedNbt?.Tags?.value?.value)).has(tag)).at(-1);
  const step = async (n) => { for (let i = 0; i < n; i++) await tick(); await sleep(2); };
  const stackOf = (item, n) => new serv.PrismarineItem(serv.mcData.itemsByName[item].id, n);
  await run('gamerule naturalRegeneration false');
  const d = actor(bot, rec, {
    step, tick: step, wait: () => sleep(12), arrive: async () => { await sleep(1200); await step(4); await sleep(100); },
    async cmd(c, quiet) {
      // (/item, /execute: not among Space Squid's)
      const replace = /^item replace block (\S+ \S+ \S+) container\.0 with (\S+)/.exec(c);
      if (replace) { const pos = new Vec3(...replace[1].split(' ').map(Number)); const be = await serv.containers.entityAt(player.world, pos, 'dispenser'); serv.containers.writeSlots(be, [stackOf(replace[2], 1)]); return; }
      if (c.startsWith('execute as')) { for (const e of Object.values(serv.entities)) if ((e.tags ?? new Set(e.savedNbt?.Tags?.value?.value)).has('h')) { if (e.livingKind) serv.horses.remove(e, { unloaded: true }); else e.destroy(); } return; }
      // (by the console, as the vanilla server's: the player's own are for the world they are in)
      const elsewhere = /^execute in minecraft:(\w+) run (.+)/.exec(c);
      if (elsewhere) { await perform(serv, Object.assign(consoleSource(serv), { world: elsewhere[1] === 'the_nether' ? serv.worlds.nether : serv.overworld }), elsewhere[2]); return; }
      await run(c, quiet);
    },
    horse: async () => { const e = tagged('h'); return e && !e.removed && !e.dead ? serv.entityToNbt(e) : undefined; },
    idOf: async (tag) => tagged(tag).id,
    async stand(p) { await player.teleport(new Vec3(...p)); await sleep(12); },
    async hold(item, n = 1) { player.heldItemSlot = 0; player.inventory.updateSlot(36, null); await run('clear @s', true); if (item !== 'air') await run(`give @s ${item} ${n}`); },
    async give(slots) { player.inventory.slots.forEach((s, i) => { if (s) player.inventory.updateSlot(i, null); }); for (const [slot, [item, n]] of Object.entries(slots)) player.inventory.updateSlot(Number(slot) < 9 ? 36 + Number(slot) : Number(slot), stackOf(item, n)); },
    useOn: (pos, options) => actions.use(pos, options),
    hand: async () => { const item = player.inventory.slots[36]; return item ? `${item.count} ${item.name}` : 'nothing'; },
    lying: async () => { const all = {}; for (const e of Object.values(serv.entities)) if (e.name === 'item') all[e.item.name] = (all[e.item.name] ?? 0) + e.item.count; return Object.entries(all).map(([n, c]) => `${c} ${n}`).sort(); },
    inventory: async () => serv.entityNbt(player).value.Inventory.value.value,
    place: async () => [player.position.x, player.position.y, player.position.z].map(round).join(' '),
    seat: async () => [player.position.x, player.position.y, player.position.z].map(round).join(' '),
    health: async () => player.health
  });
  return { d, errors, stop: async () => { await sleep(20); await stop(); } };
}
/** the sound events by their numbers (the game's own report: minecraft-data's are not the network's) */
const soundNames = () => {
  const pin = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.redstoneTables;
  const { entries } = JSON.parse(fs.readFileSync(path.join(serverData(pin.version, pin, path.join(scratch, 'data')), 'reports/registries.json'), 'utf8'))['minecraft:sound_event'];
  return new Map(Object.entries(entries).map(([name, { protocol_id: id }]) => [id, strip(name)]));
};
async function vanillaActor(server, registry, sounds) {
  const { run, bot, step, stop, actions } = await vanillaStage(h, server, registry);
  const rec = recorder(bot, (sound) => sound.data?.soundName ?? sounds.get(sound.soundId) ?? `${sound.soundId}`);
  const uuids = new Map();
  bot._client.on('spawn_entity', (p) => uuids.set(p.objectUUID, p.entityId));
  const nbtOf = async (what) => { const out = await run(`data get entity ${what}`), at = out.search(/[{[]/); return at < 0 ? undefined : snbt.parse(out.slice(at)); };
  const steps = async (n) => { for (let i = 0; i < n; i++) await step(); await sleep(20); };
  const d = actor(bot, rec, {
    // (a client that does not say it has loaded is waited for 60 ticks)
    step: steps, tick: (n) => sleep(n * 55), wait: () => sleep(80), arrive: () => sleep(4500),
    async cmd(c, quiet) { const r = await run(/^(gamemode|clear)/.test(c) ? `execute as Testeur run ${c}` : c); if (!quiet && /Unknown|Incorrect|Expected|Invalid|Unable/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
    horse: async () => (await nbtOf('@e[tag=h,limit=1]'))?.value,
    async idOf(tag) { const nbt = await nbtOf(`@e[tag=${tag},limit=1]`); const uuid = nbt.value.UUID.value.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'); await until(`${tag} seen`, () => { actions.look(0, 0); return uuids.has(uuid); }, 10000); return uuids.get(uuid); },
    async stand(p) { await run(`tp Testeur ${p.join(' ')}`); await sleep(100); actions.look(0, 0); await sleep(60); },
    async hold(item, n = 1) { await run('clear Testeur'); await run(`item replace entity Testeur hotbar.0 with ${item}${item === 'air' ? '' : ` ${n}`}`); },
    async give(slots) { await run('clear Testeur'); for (const [slot, [item, n]] of Object.entries(slots)) await run(`item replace entity Testeur ${Number(slot) < 9 ? `hotbar.${slot}` : `inventory.${Number(slot) - 9}`} with ${item} ${n}`); },
    useOn: (pos, options) => actions.use(pos, options),
    async hand() { const all = await d.inventoryNow(), one = all.find((i) => num(i.Slot) === 0); return one ? `${num(one.count)} ${strip(one.id.value)}` : 'nothing'; },
    async lying() {
      const all = {};
      for (;;) {
        await run('tag @e[type=item,tag=!read,limit=1] add reading');
        const nbt = await nbtOf('@e[tag=reading,limit=1]');
        if (!nbt) break;
        const { id, count } = nbt.value.Item.value;
        all[strip(id.value)] = (all[strip(id.value)] ?? 0) + num(count);
        await run('tag @e[tag=reading] add read');
        await run('tag @e[tag=reading] remove reading');
      }
      await run('tag @e[type=item] remove read');
      return Object.entries(all).map(([n, c]) => `${c} ${n}`).sort();
    },
    inventory: () => d.inventoryNow(),
    place: async () => placeWords({ Pos: await nbtOf('Testeur Pos') }),
    async seat() {
      await run('execute at Testeur run summon marker ~ ~ ~ {Tags:["seat"]}');
      const words = placeWords({ Pos: await nbtOf('@e[tag=seat,limit=1] Pos') });
      await run('kill @e[tag=seat]');
      return words;
    },
    health: async () => Number(/(-?[\d.]+)f/.exec(await run('data get entity Testeur Health'))[1])
  });
  // (a part at a time: an answer of the remote console is cut past 4 KB)
  d.inventoryNow = async () => (await nbtOf('Testeur Inventory'))?.value?.value ?? [];
  await run('gamemode survival Testeur');
  await run('gamerule naturalRegeneration false');
  return { d, stop: async () => { await run('execute as @e[tag=h] run tp @s 1000 300 1000'); await run('kill @e[type=!player]'); await steps(22); await run('gamemode creative Testeur'); await stop(); } };
}
/** the notes that differ */
const noteDifferences = (mine, theirs, name) => {
  const out = [];
  for (let i = 0; i < Math.max(mine.length, theirs?.length ?? 0); i++) {
    const [a, b] = [mine[i], theirs?.[i]];
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push(`${name}, ${a?.[0] ?? b?.[0]}:\n    here    ${a?.slice(1).join(' / ')}\n    vanilla ${b?.slice(1).join(' / ')}`);
  }
  return out;
};

// ================================================================================================ the saves
/** horses with something in every field, and some with nothing */
const SAVED = {
  plain: ['horse', ''],
  known: ['horse', `Tame:1b,Owner:[I;1,2,3,4],Temper:42,Variant:1026,${SADDLE},body_armor_item:{id:"minecraft:leather_horse_armor",count:1,components:{"minecraft:dyed_color":{rgb:255}}},body_armor_drop_chance:2f,CustomName:'"Tornade"',CustomNameVisible:1b,PersistenceRequired:1b,Health:20.5f`],
  strong: ['horse', 'attributes:[{id:"minecraft:max_health",base:27d},{id:"minecraft:movement_speed",base:0.3012d},{id:"minecraft:jump_strength",base:0.91d}],Health:27f,LeftHanded:1b,Variant:6'],
  foal: ['donkey', 'Age:-12000,ForcedAge:30,EatingHaystack:1b,Bred:1b'],
  loving: ['donkey', 'Tame:1b,InLove:500,LoveCause:[I;5,6,7,8]'],
  loaded: ['mule', `Tame:1b,ChestedHorse:1b,${SADDLE},Items:[{Slot:0b,id:"minecraft:stone",count:5},{Slot:14b,id:"minecraft:diamond_sword",count:1,components:{"minecraft:damage":3}}]`],
  tied: ['horse', `leash:[I;11,${Y},8]`],
  led: ['mule', 'leash:{UUID:[I;1,2,3,4]}'],
  trap: ['skeleton_horse', 'SkeletonTrapTime:12,Tame:1b'],
  still: ['zombie_horse', 'NoAI:1b,Silent:1b,NoGravity:1b,Invulnerable:1b,Glowing:1b,Air:120s,Tags:["a","b"]'],
  ridden: ['horse', 'Passengers:[{id:"minecraft:pig",NoAI:1b}]']
};
const saveCommand = (name, i) => { const [kind, nbt] = SAVED[name]; const own = /Tags:/.test(nbt) ? nbt.replace('Tags:[', `Tags:["s${i}",`) : `Tags:["s${i}"]${nbt ? `,${nbt}` : ''}`; return `summon ${kind} ${2.5 + i * 3} ${Y} 4.5 {${own}}`; };
/** an NBT value as text, its fields in one order; numbers as written to six places, what no entity keeps left out */
const VOLATILE = new Set(['id', 'UUID', 'Brain', 'WorldUUIDMost', 'WorldUUIDLeast', 'FallDistance']);
const tagWords = (tag) => {
  if (tag.type === 'compound') return `{${Object.keys(tag.value).filter((k) => !VOLATILE.has(k)).sort().map((k) => `${k}:${tagWords(tag.value[k])}`).join(',')}}`;
  if (tag.type === 'list') return `[${(tag.value.value ?? []).map((value) => tagWords({ type: tag.value.type, value })).sort().join(',')}]`;
  if (/Array$/.test(tag.type)) return `[${tag.type[0]};${[...tag.value].join(',')}]`;
  if (typeof tag.value === 'number') return `${/float|double/.test(tag.type) ? round(tag.value) : tag.value}${{ byte: 'b', short: 's', float: 'f', double: 'd', long: 'l' }[tag.type] ?? ''}`;
  return JSON.stringify(tag.type === 'long' ? String(tag.value) : tag.value);
};
/** its strength where it is not its type's (the game writes the one it has looked at), its riders by their names */
const DEFAULT = new Set(['max_health 53', 'max_health 15', 'movement_speed 0.225', 'movement_speed 0.175', 'movement_speed 0.2', 'jump_strength 0.7', 'jump_strength 0.5', 'follow_range 16']);
const plainly = ({ attributes, Passengers, ...nbt }) => ({
  ...nbt, Passengers: { type: 'string', value: (Passengers?.value?.value ?? []).map((p) => strip(p.id.value)).join() },
  attributes: { type: 'string', value: (attributes?.value?.value ?? []).map((a) => `${strip(a.id.value)} ${round(num(a.base))}${a.modifiers ? ` ${tagWords(a.modifiers)}` : ''}`).filter((a) => !DEFAULT.has(a)).sort().join(', ') }
});
/** the fields that differ between two horses' */
const fieldDifferences = (a, b) => fieldsApart(plainly(a), plainly(b));
const fieldsApart = (mine, theirs) => [...new Set([...Object.keys(mine), ...Object.keys(theirs)])].filter((k) => !VOLATILE.has(k))
  .filter((k) => (mine[k] ? tagWords(mine[k]) : undefined) !== (theirs[k] ? tagWords(theirs[k]) : undefined))
  .map((k) => `${k}: ${mine[k] ? tagWords(mine[k]) : 'none'}, vanilla ${theirs[k] ? tagWords(theirs[k]) : 'none'}`);
/** in Space Squid: the game's own read and written back, and ours as a vanilla server read them */
async function saves({ theirs = {}, ours = {} }) {
  const world = path.join(scratch, 'saves');
  const { serv, player, cmd, errors, stop } = await squidStage(h, world);
  await cmd(`setblock 11 ${Y} 8 oak_fence`);
  const wrong = [];
  for (const [i, name] of Object.keys(SAVED).entries()) {
    const nbt = theirs[name] && snbt.parse(theirs[name]).value;
    const back = nbt && serv.vehicles.toNbt(serv.vehicles.fromNbt(player.world, { ...nbt, id: { type: 'string', value: `minecraft:${SAVED[name][0]}` } }));
    wrong.push(...(nbt ? fieldDifferences(back, nbt) : ['no vanilla save recorded']).map((w) => `${name}, vanilla's read and written back: ${w}`));
    await cmd(saveCommand(name, i));
    const mine = Object.values(serv.entities).find((e) => e.tags?.has(`s${i}`));
    const read = ours[name] && snbt.parse(ours[name]).value;
    // (what the game adds to what it reads)
    if (!mine) wrong.push(`${name}: not summoned`);
    if (read && mine) wrong.push(...fieldDifferences(serv.vehicles.toNbt(mine), read).filter((w) => !/: none, vanilla/.test(w)).map((w) => `${name}, ours as vanilla reads it: ${w}`));
  }
  if (errors.length) wrong.push(errors[0]);
  const before = Object.values(serv.entities).filter((e) => e.livingKind).length;
  await serv.saveEverything();
  await stop();
  return { wrong, world, count: before };
}
/** the vanilla server's side: its own horses, then a world Space Squid saved */
async function recordSaves(server, registry) {
  const { run, stop } = await vanillaStage(h, server, registry);
  const theirs = {}, ours = {};
  const text = async (what) => { const out = await run(`data get entity ${what}`); return out.slice(out.indexOf('{')); };
  await run(`setblock 11 ${Y} 8 oak_fence`);
  for (const [i, name] of Object.keys(SAVED).entries()) { await run(saveCommand(name, i)); theirs[name] = await text(`@e[tag=s${i},limit=1]`); }
  await stop();
  const { world } = await saves({});
  return { theirs, world, async open(second) {
    await until('its entities loaded', async () => /has the following/.test(await second.rcon.run('data get entity @e[tag=s0,limit=1]')), 60000);
    for (const [i, name] of Object.keys(SAVED).entries()) { const out = await second.rcon.run(`data get entity @e[tag=s${i},limit=1]`); ours[name] = out.slice(out.indexOf('{')); }
    return { theirs, ours };
  } };
}

// ================================================================================================ how they are born
const KINDS = ['horse', 'donkey', 'mule', 'skeleton_horse', 'zombie_horse'];
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const spread = (list) => { const m = mean(list); return Math.sqrt(mean(list.map((v) => (v - m) ** 2))); };
/** [mean, spread] of each number by what the game's code says of it (AbstractHorse.generateMaxHealth, generateSpeed, generateJumpStrength) */
const uniform = (n) => Math.sqrt((n * n - 1) / 12);
const BORN = {
  health: [15 + 3.5 + 4, Math.hypot(uniform(8), uniform(9))], speed: [0.225, 0.075 * Math.sqrt(3 / 12)], jump: [0.7, 0.2 * Math.sqrt(3 / 12)], follow: [0, 0.11485 * Math.sqrt(1 / 6)]
};
const ROLLED = { horse: ['health', 'speed', 'jump'], donkey: ['health'], mule: ['health'], skeleton_horse: ['jump'], zombie_horse: ['jump'] };
const bornOf = (nbt) => {
  const base = (id) => { const a = (nbt.attributes?.value?.value ?? []).find((x) => strip(x.id.value) === id); return a && num(a.base); };
  const follow = (nbt.attributes?.value?.value ?? []).find((x) => strip(x.id.value) === 'follow_range')?.modifiers?.value?.value?.[0];
  return { health: base('max_health'), speed: base('movement_speed'), jump: base('jump_strength'), follow: follow && num(follow.amount), left: num(nbt.LeftHanded), variant: num(nbt.Variant), full: num(nbt.Health) };
};
async function born(vanilla = {}) {
  const { serv, player, stop } = await squidStage(h, path.join(scratch, 'born'));
  const N = 3000, wrong = [];
  const near = (what, got, want, sd, n) => { if (Math.abs(got - want) > 4.5 * sd / Math.sqrt(n)) wrong.push(`${what}: ${got}, the game ${want}`); };
  for (const kind of KINDS) {
    const all = [];
    for (let i = 0; i < N; i++) {
      const e = serv.horses.spawn(kind, player.world, new Vec3(5, Y, 5));
      all.push(bornOf(serv.vehicles.toNbt(e)));
      serv.horses.remove(e, { unloaded: true });
    }
    for (const what of ['health', 'speed', 'jump', 'follow']) {
      const list = all.map((o) => o[what]);
      if (what !== 'follow' && !ROLLED[kind].includes(what)) { if (vanilla[kind]?.[what] && round(list[0]) !== round(vanilla[kind][what][0])) wrong.push(`${kind}, ${what}: ${list[0]}, vanilla ${vanilla[kind][what][0]}`); continue; }
      const [m, sd] = BORN[what];
      near(`${kind}, ${what}`, mean(list), m, sd, N);
      near(`${kind}, how far ${what} goes`, spread(list), sd, sd, N);
      // (and what a vanilla server's were: the same formula)
      const [vm, vsd, n] = vanilla[kind]?.[what] ?? [m, sd, N];
      near(`${kind}, vanilla's ${what}`, vm, m, sd, n);
      near(`${kind}, how far vanilla's ${what} goes`, vsd, sd, sd, n);
    }
    near(`${kind}, left-handed`, mean(all.map((o) => o.left)), 0.05, 0.218, N);
    if (all.some((o) => o.full !== Math.fround(o.health))) wrong.push(`${kind}: born hurt`);
    const looks = new Map();
    for (const o of all) looks.set(o.variant, (looks.get(o.variant) ?? 0) + 1);
    if (kind === 'horse') { if (looks.size !== 35 || [...looks].some(([v, n]) => (v & 255) > 6 || v >> 8 > 4 || Math.abs(n - N / 35) > 5 * Math.sqrt(N / 35))) wrong.push(`${looks.size} coats: ${[...looks]}`); }
    else if (looks.size !== 1) wrong.push(`${kind}: ${looks.size} coats`);
  }
  // ---- a foal's: between its parents', a little past them, never out of the game's bounds; its coat and its marks
  const [a, b] = [['attributes:[{id:"max_health",base:29d},{id:"movement_speed",base:0.33d},{id:"jump_strength",base:0.5d}],Variant:3'], ['attributes:[{id:"max_health",base:24d},{id:"movement_speed",base:0.3d},{id:"jump_strength",base:0.6d}],Variant:1025']]
    .map(([nbt]) => serv.summon(player.world, 'minecraft:horse', new Vec3(5, Y, 5), snbt.parse(`{${nbt}}`).value));
  const foals = Array.from({ length: N }, () => { const { kind, prepare } = serv.horses.own.offspring(a, b); const e = serv.horses.spawn(kind, player.world, new Vec3(5, Y, 5), { prepare }); const o = bornOf(serv.vehicles.toNbt(e)); assert.ok(e.growth === -24000 && e.dimensions[1] === Math.fround(0.8)); serv.horses.remove(e, { unloaded: true }); return o; });
  // (AbstractHorse.createOffspringAttribute, worked out here apart, a million times over)
  const LIMITS = { health: [15, 30], speed: [0.1125, 0.3375], jump: [0.4, 1] };
  for (const [what, x, y] of [['health', 29, 24], ['speed', 0.33, 0.3], ['jump', 0.5, 0.6]]) {
    const [min, max] = LIMITS[what], width = Math.abs(x - y) + 0.3 * (max - min);
    const model = Array.from({ length: 200000 }, () => { const v = (x + y) / 2 + width * ((Math.random() + Math.random() + Math.random()) / 3 - 0.5); return v > max ? 2 * max - v : v < min ? 2 * min - v : v; });
    const list = foals.map((o) => o[what]);
    near(`a foal's ${what}`, mean(list), mean(model), spread(model), N);
    near(`how far a foal's ${what} goes`, spread(list), spread(model), spread(model), N);
    if (Math.min(...list) < min - 1e-6 || Math.max(...list) > max + 1e-6) wrong.push(`a foal's ${what} out of bounds`);
  }
  near('a foal of its first parent\'s coat', mean(foals.map((o) => Number((o.variant & 255) === 3))), 4 / 9 + 1 / 63, 0.5, N);
  near('a foal of its other parent\'s marks', mean(foals.map((o) => Number(o.variant >> 8 === 4))), 2 / 5 + 1 / 25, 0.5, N);
  await stop();
  return wrong;
}
async function recordBorn(server, registry) {
  const { run, stop } = await vanillaStage(h, server, registry);
  const out = {};
  for (const kind of KINDS) {
    const all = [];
    for (let i = 0; i < 400; i++) {
      await run(`summon ${kind} 5 ${Y} 5`);
      const text = await run('data get entity @e[tag=!counted,type=!player,limit=1]');
      all.push(bornOf(snbt.parse(text.slice(text.indexOf('{'))).value));
      await run('execute as @e[type=!player] run tp @s 1000 300 1000');
    }
    out[kind] = Object.fromEntries(['health', 'speed', 'jump', 'follow'].map((what) => { const list = all.map((o) => o[what]).filter((v) => v !== undefined); return [what, list.length ? [mean(list), spread(list), list.length] : undefined]; }));
  }
  await stop();
  return out;
}

// ================================================================================================ what a trace does not show
/** the world left while riding and opened again, a page closed without leaving it, r23's horses, another player's view, taming, the
 * distance counted, a rider moved, drowned, killed; what a tick costs */
async function lives() {
  const world = path.join(scratch, 'lives');
  let stage = await squidStage(h, world, { gameMode: 0, 'max-players': 2 });
  const pos = (x, y, z) => new Vec3(x, y, z);
  const summon = async (kind, nbt, at = [8, Y, 8]) => { const known = new Set(stage.serv.horses.all); await stage.cmd(`summon ${kind} ${at.join(' ')} {${nbt}}`); return [...stage.serv.horses.all].find((e) => !known.has(e)); };
  const go = async (n = 1) => { for (let i = 0; i < n; i++) await stage.tick(); };
  const use = async (e, sneaking = false) => { stage.bot._client.write('use_entity', { target: e.id, mouse: 0, hand: 0, sneaking }); await sleep(15); };
  /** (from beside it: thrown off, or left alone, they are not where they were) */
  const mount = async (e) => { await stage.player.teleport(e.position.offset(0, 0, 1.8)); await sleep(15); await use(e); await until(`on the ${e.livingKind}`, () => stage.player.vehicle === e, 3000); };
  const act = async (actionId, jumpBoost = 0) => { stage.bot._client.write('entity_action', { entityId: stage.player.id, actionId, jumpBoost }); await sleep(10); };
  const drive = async (x, y, z, yaw = 0) => { stage.bot._client.write('vehicle_move', { x, y, z, yaw, pitch: 0, onGround: true }); await sleep(3); await go(); };
  const { mcData } = stage.serv;
  const item = (name, n = 1) => new stage.serv.PrismarineItem(mcData.itemsByName[name].id, n);

  // ---- tamed: a full temper at the first try, none thrown off with a little more of it, the client told each
  let told = [];
  stage.bot._client.on('entity_status', ({ entityStatus }) => told.push(entityStatus));
  await stage.player.teleport(pos(8, Y, 10));
  for (const [temper, status] of [[100, 7], [0, 6]]) {
    const e = await summon('horse', `Temper:${temper}`);
    told = [];
    await mount(e);
    for (let i = 0; i < 1500 && stage.player.vehicle === e && !e.isTamed(); i++) await stage.tick();
    await sleep(10);
    assert.ok(told.includes(status), `temper ${temper}: status ${status} (${told})`);
    if (temper) { assert.ok(e.isTamed() && e.owner === stage.player.uuid && stage.player.vehicle === e, 'tamed, its rider still on it, its owner'); await act('start_sneaking'); await go(2); await act('stop_sneaking'); }
    else assert.ok(!stage.player.vehicle && !e.isTamed() && e.temper === 5 && e.is('standing'), 'thrown off, a little calmer, rearing');
    e.destroy();
  }

  // ---- the distance; a second player sees it driven; the first leaves the world on its back and comes back on it
  const e = await summon('horse', `Tame:1b,${SADDLE},Variant:1027,CustomName:'"Tornade"',body_armor_item:{id:"minecraft:golden_horse_armor",count:1},body_armor_drop_chance:2f,attributes:[{id:"max_health",base:28d},{id:"movement_speed",base:0.31d},{id:"jump_strength",base:0.9d}],Health:21f`);
  const second = await stage.join('Invite');
  await second.player.teleport(pos(4, Y, 4));
  await sleep(100);
  await mount(e);
  const stat = () => stage.player.stats?.get?.('custom:horse_one_cm') ?? stage.player.getStat?.('custom', 'horse_one_cm') ?? 0;
  const from = stat();
  for (let i = 1; i <= 20; i++) await drive(8 + i * 0.4, Y, 8, 270);
  await go(4);
  await sleep(60);
  assert.ok(Math.abs(stat() - from - 800) <= 25, `the distance on its back: ${stat() - from} cm`);
  const seen = Object.values(second.bot.entities).find((o) => o.name === 'horse');
  assert.ok(seen && seen.position.distanceTo(e.position) < 0.2, `the other player sees it where it is (${seen?.position}, ${e.position})`);
  assert.equal(seen.passengers?.[0]?.username ?? stage.player.username, stage.player.username, 'with its rider');
  // (a guest's own horse: moves too far at once refused, his place told)
  const other = await summon('mule', `Tame:1b,${SADDLE}`, [4, Y, 2]);
  second.bot._client.write('use_entity', { target: other.id, mouse: 0, hand: 0, sneaking: false });
  await sleep(20);
  await go();
  let back;
  second.bot._client.on('vehicle_move', (p) => { back = p; });
  second.bot._client.write('vehicle_move', { x: 24, y: Y, z: 2, yaw: 0, pitch: 0, onGround: true });
  await sleep(20);
  assert.ok(second.player.vehicle === other && back && Math.abs(back.x - 4.5) < 1 && Math.abs(other.position.x - 4.5) < 1, 'a guest who jumps 20 blocks is put back');
  second.player._client.end("left");
  await go(3);
  await sleep(50);
  assert.ok(![...stage.serv.horses.all].includes(other), 'a guest who leaves takes his mule along');
  // (a chest full, killed by the page: what the files have as the game goes)
  const loaded = await summon('donkey', 'Tame:1b,ChestedHorse:1b', [12, Y, 12]);
  await stage.player.teleport(pos(12, Y, 14));
  loaded.slots[5] = item('diamond', 64);
  stage.serv.horses.own.gearChanged(loaded);
  await mount(e);
  await go(2);
  const place = e.position.clone();
  await stage.serv.saveEverything();
  await stage.stop();
  const reopen = async () => { stage = { ...stage, ...await openAgain(world, { gameMode: 0 }) }; };
  await reopen();
  await until('its rider back on it', () => stage.player.vehicle?.livingKind === 'horse');
  const again = stage.player.vehicle;
  assert.deepEqual([again.position.distanceTo(place) < 0.01, again.variant, again.slots[0]?.name, again.slots[1]?.name, again.attributes.jump_strength, /* (a point more by chance) */ again.health === 21 || again.health === 22, again.customName?.text ?? again.customName, again.isTamed()],
    [true, 1027, 'saddle', 'golden_horse_armor', 0.9, true, 'Tornade', true], 'the same horse');
  assert.equal([...stage.serv.horses.all].filter((o) => o.livingKind === 'horse').length, 1, 'once');
  await until('the donkey back', () => [...stage.serv.horses.all].some((o) => o.livingKind === 'donkey' && o.slots[5]?.count === 64));
  // (its client on it too, its strength and its saddle known: what it moves it by)
  await go(4);
  await until('its client on it', () => stage.bot.vehicle?.id === again.id);
  assert.ok(Object.values(stage.bot.vehicle.attributes ?? {}).some(({ value }) => Math.abs(value - 0.31) < 1e-9), 'its client knows its speed');

  // ---- got off and on as the world is saved, the page closed at any moment: always in its chunk's file or in its rider's; in both,
  // it is there once, its rider on it (looked at below, once this world is left)
  const RegionFile = createRequire(h.req.resolve('flying-squid/package.json'))('prismarine-provider-anvil/src/region'), nbtOf = h.req('prismarine-nbt').parseUncompressed;
  const { uuidIn } = h.lib('nbtValues.js'), { writeFile } = fs.promises, { setOffset } = RegionFile.prototype, cut = path.join(scratch, 'cut');
  const uuidsIn = (all) => all.flatMap((one) => [uuidIn(one), ...uuidsIn(one.Passengers?.value?.value ?? [])]);
  const inFiles = () => {
    const chunks = fs.readdirSync(path.join(world, 'entities')).flatMap((name) => {
      const bytes = fs.readFileSync(path.join(world, 'entities', name));
      return Array.from({ length: 1024 }, (_, i) => bytes.readUInt32BE(i * 4)).filter(Boolean).flatMap((offset) => { const at = (offset >> 8) * 4096; return uuidsIn(nbtOf(zlib.inflateSync(bytes.subarray(at + 5, at + 4 + bytes.readUInt32BE(at)))).value.Entities.value.value ?? []); });
    });
    const ridden = nbtOf(zlib.gunzipSync(fs.readFileSync(path.join(world, 'playerdata', `${stage.player.uuid}.dat`)))).value.RootVehicle?.value.Entity?.value;
    return [chunks.includes(again.uuid), ridden ? uuidsIn([ridden]).includes(again.uuid) : false];
  };
  const writes = [];
  const watch = () => { const now = inFiles(); writes.push(now.map(Number).join('')); if (now[0] && now[1] && !fs.existsSync(cut)) fs.cpSync(world, cut, { recursive: true }); };
  await stage.serv.saveEverything();
  fs.promises.writeFile = async (file, ...more) => {
    // (as slow as a browser's storage)
    const theirs = /playerdata.+[.]dat$/.test(file);
    if (theirs) await sleep(40);
    await writeFile.call(fs.promises, file, ...more);
    if (theirs) watch();
  };
  RegionFile.prototype.setOffset = async function (...more) { await setOffset.apply(this, more); if (/entities/.test(this.fileName)) watch(); };
  try {
    for (let round = 0; round < 6; round++) {
      if (stage.player.vehicle) { await act('start_sneaking'); await go(2); await act('stop_sneaking'); } else { await mount(again); await go(); }
      assert.equal(!!stage.player.vehicle, round % 2 === 1, `off and on again (${round})`);
      // (as the world does by itself a second after a block or a slot changed; then the whole save)
      if (round % 4 < 2) { stage.serv.saveTogether(); await sleep(100); }
      await stage.serv.saveEverything();
    }
  } finally { fs.promises.writeFile = writeFile; RegionFile.prototype.setOffset = setOffset; }
  assert.ok(writes.length >= 12 && !writes.includes('00'), `a horse got off and on, in neither file after a write (its chunk's, its rider's: ${writes.join(' ')})`);
  assert.deepEqual(inFiles(), [false, true], 'once they are written, in its rider\'s alone');
  assert.ok(fs.existsSync(cut), 'a world cut between two writes');

  // ---- moved with its rider, its rider moved, drowned, dead
  await stage.cmd('tp @e[type=horse,limit=1] 20 14 20');
  await stage.tick();
  assert.ok(stage.player.vehicle === again && stage.player.position.distanceTo(again.position) < 2, 'a horse sent elsewhere takes its rider along');
  await stage.cmd(`tp @s 6 ${Y} 6`);
  assert.ok(!stage.player.vehicle && again.passengers.length === 0, 'its rider sent elsewhere is off it');
  await stage.cmd(`fill 18 ${Y} 18 22 ${Y + 3} 22 glass`);
  await stage.cmd(`fill 19 ${Y} 19 21 ${Y + 3} 21 water`);
  await stage.cmd(`tp @e[type=horse,limit=1] 20.5 ${Y} 20.5`);
  await stage.player.teleport(pos(20.5, Y + 3, 20.5));
  await sleep(20);
  assert.ok(stage.serv.vehicles.startRiding(stage.player, again, true));
  await go(2);
  assert.ok(!stage.player.vehicle, 'its rider\'s head under the water: off it');
  // ---- sent elsewhere while its client's moves from where it was are on their way
  await stage.player.teleport(pos(24, Y, 24));
  await stage.cmd(`tp @e[type=horse,limit=1] 24.5 ${Y} 26.5`);
  await sleep(15);
  await mount(again);
  await go(2);
  stage.serv.vehicles.teleport(again, pos(24.5, Y + 30, 26.5));
  assert.ok(stage.player.pendingTeleport, 'its driver\'s answer awaited');
  stage.serv.vehicles.driven.move(stage.player, { x: 24.5, y: Y, z: 26.6, yaw: 0, pitch: 0, onGround: true });
  assert.equal(again.position.y, Y + 30, 'a move from where it was is not taken');
  await sleep(20);
  assert.ok(!stage.player.pendingTeleport && !stage.player.validateNextPosition, 'answered');
  await stage.cmd(`tp @e[type=horse,limit=1] 24.5 ${Y} 26.5`);
  await sleep(20);
  // ---- to another world with its rider, whose client's last moves in this one come after: not taken there
  const { perform, consoleSource } = h.req('flying-squid/dist/lib/commands/source');
  for (const [world, y, old] of [[stage.serv.worlds.nether, 200, Y], [stage.serv.overworld, Y, 200]]) {
    await perform(stage.serv, Object.assign(consoleSource(stage.serv), { world }), `tp @e[type=horse,limit=1] 24.5 ${y} 26.5`);
    await go();
    stage.serv.vehicles.driven.move(stage.player, { x: 24.5, y: old, z: 26.6, yaw: 0, pitch: 0, onGround: true });
    assert.deepEqual([again.position.y, again.world === world, stage.player.world === world, stage.player.vehicle === again], [y, true, true, true], 'in the other world with its rider');
    await until('there', () => !stage.player.changingWorld && !stage.player.pendingTeleport);
    await go();
    stage.serv.vehicles.driven.move(stage.player, { x: 24.6, y, z: 26.5, yaw: 0, pitch: 0, onGround: true });
    assert.equal(again.position.x, 24.6, 'driven on there');
  }
  // ---- killed under its rider, the world left meanwhile: it dies on, what it leaves is there once
  await stage.cmd('kill @e[type=horse]');
  await go(5);
  assert.ok(!again.removed && stage.player.vehicle === again, 'its rider still on it as it dies');
  await stage.serv.saveEverything();
  await stage.stop();
  // (the world cut between two writes, above)
  const { serv: half, player: its, stop: close } = await openAgain(cut, { gameMode: 0 });
  await until('its rider on it in that world', () => its.vehicle?.livingKind === 'horse');
  await sleep(300);
  assert.equal([...half.horses.all].filter((o) => o.livingKind === 'horse').length, 1, 'there once');
  await close();
  await reopen();
  await until('its rider back on it', () => stage.player.vehicle?.livingKind === 'horse');
  const dying = stage.player.vehicle;
  assert.ok(dying.dead && dying.dyingTicks >= 5, 'still dying');
  await go(16);
  assert.ok(dying.removed && !stage.player.vehicle, 'gone a second after its death');
  const saddles = Object.values(stage.serv.entities).filter((o) => o.name === 'item' && o.item.name === 'saddle').length + stage.player.inventory.slots.filter((i) => i?.name === 'saddle').length;
  assert.equal(saddles, 1, 'one saddle of it');
  await until('the donkey there', () => [...stage.serv.horses.all].some((o) => o.livingKind === 'donkey'));
  // ---- blown up with its chest full: nothing lost
  const [donkey] = [...stage.serv.horses.all].filter((o) => o.livingKind === 'donkey');
  donkey.setHealth(1);
  await stage.serv.explode(donkey.world, donkey.position.offset(1, 0, 0), 4, { breakBlocks: false });
  await go(2);
  const lying = Object.values(stage.serv.entities).filter((o) => o.name === 'item').reduce((n, o) => n + (o.item.name === 'diamond' ? o.item.count : 0), 0);
  assert.equal(lying, 64, 'what a donkey carried lies there once it is blown up');
  await stage.stop();

  // ---- a world of r23: its horses had nothing of their own, those the game made keep theirs
  const old = path.join(scratch, 'r23');
  let w = await squidStage(h, old);
  const bare = { id: { type: 'string', value: 'minecraft:horse' }, Pos: { type: 'list', value: { type: 'double', value: [5.5, Y, 5.5] } }, Motion: { type: 'list', value: { type: 'double', value: [0, 0, 0] } }, Rotation: { type: 'list', value: { type: 'float', value: [90, 0] } }, OnGround: { type: 'byte', value: 1 }, UUID: { type: 'intArray', value: [1, 2, 3, 4] }, Health: { type: 'float', value: 22 } };
  await w.serv.keepEntity(w.player.world, bare);
  const [first] = w.serv.horses.all;
  assert.ok(first.health === first.maxHealth && first.maxHealth <= 30 && first.attributes.movement_speed !== Math.fround(0.225), 'a horse of r23 is one the game would have born, in full health');
  const kept = [first.variant, first.attributes.movement_speed];
  await w.serv.saveEverything();
  await w.stop();
  w = await openAgain(old);
  await until('it is there again', () => w.serv.horses.all.size);
  assert.deepEqual([[...w.serv.horses.all][0].variant, [...w.serv.horses.all][0].attributes.movement_speed], kept, 'and stays the same');

  // ---- what a tick costs: 30 of them wandering, then with nobody near
  for (let i = 0; i < 29; i++) await w.cmd(`summon ${['horse', 'donkey'][i % 2]} ${3 + (i % 6) * 4} ${Y} ${3 + Math.floor(i / 6) * 4}`);
  const time = async (n) => { const t = performance.now(); let worst = 0; for (let i = 0; i < n; i++) { const a = performance.now(); w.serv.vehicles.tick(w.serv.vehicles.engine.level(w.player.world)); w.serv.vehicles.sendChanges(w.serv.vehicles.engine.level(w.player.world)); worst = Math.max(worst, performance.now() - a); w.serv.tickCount++; } return [(performance.now() - t) / n, worst]; };
  await time(200);
  const [near, worst] = await time(1000);
  await w.stop();
  return `30 of them ${near.toFixed(2)} ms a tick, ${worst.toFixed(1)} at most`;
}
const openAgain = async (world, options = {}) => {
  const again = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12, ...options }, (serv) => serv.stopTickInterval());
  // (its client answers the teleports)
  playerActions(again.bot, Vec3);
  const { serv, player } = again;
  return { ...again, tick: async () => { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); }, cmd: (c) => serv.commands.use(c, { player }, true) };
};

/** the other versions: each kind by its name there, tamed, saddled, ridden, driven — by its server before 1.9 —, its window, a
 * lead, killed, saved and read back; every packet written and read by the version's protocol */
async function versions() {
  let carried;
  for (const version of (arg('--versions') ?? '1.8.8,1.10.2,1.12.2,1.14.4,1.16.5,1.19.3,1.20.4,1.21.1,1.21.6,1.21.4').split(',')) {
    const { serv, bot, player, stop } = await h.start(path.join(scratch, `v${version}`), { gameMode: 0, version, 'view-distance': 4, 'simulation-distance': 8 }, (s) => s.stopTickInterval());
    const { mcData } = serv;
    const from = (v) => mcData.version['>='](v);
    const flat = serv.supportFeature('theFlattening');
    const set = (x, y, z, n) => { const b = mcData.blocksByName[n]; return serv.setBlock(player.world, new Vec3(x, y, z), flat ? b.defaultState : b.id << 4); };
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };
    const serializer = h.req('minecraft-protocol').createSerializer({ state: 'play', isServer: true, version, customPackets: {} });
    const deserializer = h.req('minecraft-protocol').createDeserializer({ state: 'play', isServer: false, version, customPackets: {}, noErrorLogging: true });
    const bad = [], told = new Map();
    for (const name of ['spawn_entity', 'spawn_entity_living', 'entity_metadata', 'entity_update_attributes', 'update_attributes', 'entity_equipment', 'attach_entity', 'set_passengers', 'entity_head_rotation', 'entity_look', 'rel_entity_move', 'entity_move_look', 'sync_entity_position', 'entity_teleport',
      'entity_velocity', 'entity_status', 'damage_event', 'entity_destroy', 'open_horse_window', 'open_window', 'window_items', 'vehicle_move', 'sound_effect', 'named_sound_effect'])
      bot._client.on(name, (params) => {
        told.set(name, params);
        try {
          const read = deserializer.parsePacketBuffer(serializer.createPacketBuffer({ name, params })).data.params;
          if (name === 'entity_metadata') assert.deepEqual(read.metadata.map(({ key, type }) => [key, type]), params.metadata.map(({ key, type }) => [key, type]));
        } catch (e) { bad.push(`${name} ${JSON.stringify(params, (k, v) => (typeof v === 'bigint' ? String(v) : v))?.slice(0, 300)}: ${e.message}`); }
      });
    const y = 61;
    await player.teleport(new Vec3(8.5, y, 8.5));
    await sleep(100);
    for (let x = 0; x <= 15; x++) for (let z = 0; z <= 15; z++) await set(x, y - 1, z, 'stone');
    const fence = ['oak_fence', 'fence'].find((n) => mcData.blocksByName[n]);
    await set(3, y, 3, fence);
    const hold = async (name) => { player.heldItemSlot = 0; player.inventory.updateSlot(36, name ? new serv.PrismarineItem(mcData.itemsByName[name].id, 1) : null); await sleep(5); };
    const sneak = async (on) => { if (from('1.21.6')) bot._client.write('player_input', { inputs: { shift: on } }); else bot._client.write('entity_action', { entityId: player.id, actionId: on ? 'start_sneaking' : 'stop_sneaking', jumpBoost: 0 }); await sleep(10); };
    const use = async (e, sneaking) => { if (sneaking && !from('1.16')) await sneak(true); bot._client.write('use_entity', { target: e.id, mouse: 0, hand: 0, sneaking: !!sneaking, x: 0, y: 0, z: 0 }); await sleep(20); if (sneaking) await sneak(false); };
    const kinds = version === '1.8.8' || version === '1.10.2' ? KINDS.map((kind) => [kind, 'EntityHorse', `Type:${['horse', 'donkey', 'mule', 'zombie_horse', 'skeleton_horse'].indexOf(kind)}`]) : KINDS.map((kind) => [kind, kind, '']);
    for (const [kind, id, type] of kinds) {
      const known = new Set(serv.horses.all);
      await player.teleport(new Vec3(8.5, y, 10.5));
      const r = await serv.commands.use(`summon ${id} 8.5 ${y} 8.5 {Tame:1b,Temper:3,Variant:2${type ? `,${type}` : ''},CustomName:${from('1.13') ? '\'"Nom"\'' : '"Nom"'}}`, { player }, true).catch((e) => ({ error: e.message }));
      const e = [...serv.horses.all].find((o) => !known.has(o));
      assert.equal(e?.livingKind, kind, `${version}: ${id} summoned (${r?.error ?? ''})`);
      await tick(3);
      const what = `${version}, a ${kind}`;
      // (a saddle; armour; a chest)
      await hold('saddle');
      await use(e);
      assert.equal(e.slots[0]?.name, 'saddle', `${what}: saddled by a click`);
      if (kind === 'horse') { await hold('iron_horse_armor'); await use(e); assert.equal(e.slots[1]?.name, 'iron_horse_armor', `${what}: armoured`); }
      if (kind === 'donkey' || kind === 'mule') { await hold('chest'); await use(e); assert.ok(e.chested && e.slots.length === 17, `${what}: a chest on it`); e.slots[4] = new serv.PrismarineItem(mcData.itemsByName.stick.id, 9); }
      // (its window)
      await hold();
      await use(e, true);
      const window = player.customWindow;
      assert.ok(window && window.slots.length === e.slots.length + 36, `${what}: its window`);
      assert.ok(told.get(from('1.14') ? 'open_horse_window' : 'open_window')?.entityId === e.id, `${what}: told as the version's`);
      window.close();
      await tick();
      // (on it, driven)
      await use(e);
      assert.equal(player.vehicle, e, `${what}: got on`);
      await tick();
      await until(`${what}: its client on it`, () => bot.vehicle?.id === e.id);
      if (from('1.9')) {
        for (let i = 1; i <= 5; i++) { bot._client.write('vehicle_move', { x: 8.5 + i * 0.3, y, z: 8.5, yaw: 270, pitch: 0, onGround: true }); await sleep(3); await tick(); }
        assert.ok(Math.abs(e.position.x - 10) < 1e-6, `${what}: driven by its client (${e.position.x})`);
        // (sent elsewhere: its client, which takes no other word of where it is, told)
        for (const up of [30, 0]) {
          serv.vehicles.teleport(e, new Vec3(10, y + up, 8.5));
          await until(`${what}: its client told where it was sent`, () => bot.vehicle?.position.y === y + up);
          bot._client.write('teleport_confirm', { teleportId: player.lastTeleportId });
          await sleep(5);
          bot._client.write('vehicle_move', { x: 10, y: y + up, z: 8.5, yaw: 270, pitch: 0, onGround: true });
          await sleep(3);
          await tick();
          assert.ok(!player.pendingTeleport && e.position.y === y + up, `${what}: there (${e.position})`);
        }
      } else {
        bot._client.write('look', { yaw: 270, pitch: 0, onGround: true });
        for (let i = 0; i < 9; i++) { bot._client.write('steer_vehicle', { sideways: 0, forward: 0.98, jump: 0 }); await sleep(2); await tick(); }
        assert.ok(e.position.x > 9.5, `${what}: driven by its rider's keys (${e.position.x})`);
        bot._client.write('entity_action', { entityId: player.id, actionId: 'start_riding_jump', jumpBoost: 100 });
        bot._client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 0 });
        let top = 0;
        for (let i = 0; i < 12; i++) { await sleep(2); await tick(); top = Math.max(top, e.position.y - y); }
        assert.ok(top > 1, `${what}: jumps (${top})`);
      }
      // (off it, led, tied, killed: what it leaves)
      if (from('1.21.6')) bot._client.write('player_input', { inputs: { shift: true } });
      else if (mcData.protocol.play.toServer.types.packet_steer_vehicle && !from('1.21.2')) bot._client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 2 });
      else bot._client.write('entity_action', { entityId: player.id, actionId: 'start_sneaking', jumpBoost: 0 });
      await sleep(10);
      await tick(2);
      await sneak(false);
      assert.ok(!player.vehicle, `${what}: got off`);
      await player.teleport(e.position.offset(0, 0, 1.8));
      await hold('lead');
      await use(e);
      assert.equal(e.leash?.holder, player, `${what}: led`);
      await until(`${what}: its lead told`, () => told.get('attach_entity')?.entityId === e.id);
      e.teleport(new Vec3(5.5, y, 6.5));
      serv.leashes.bindPlayerMobs(player, player.world, new Vec3(3, y, 3));
      assert.ok(e.leash.holder.isKnot, `${what}: tied to a fence`);
      await tick(2);
      // (saved, read back)
      const nbt = serv.entityToNbt(e);
      assert.equal(nbt.id.value.replace('minecraft:', ''), id, `${what}: saved under its name`);
      h.req('prismarine-nbt').writeUncompressed({ type: 'compound', name: '', value: nbt });
      serv.horses.remove(e, { unloaded: true });
      const again = serv.entityFromNbt(player.world, nbt);
      const words = (o) => [o.livingKind, o.isTamed(), o.temper, o.variant, o.slots.map((s) => s && `${s.count} ${s.name}`), o.chested, o.attributes, o.health];
      assert.deepEqual(words(again), words(e), `${what}: read back`);
      await tick(2);
      assert.ok(again.leash?.holder?.isKnot, `${what}: tied again`);
      again.kill();
      await tick(2);
      const lying = Object.values(serv.entities).filter((o) => /^item$/i.test(o.name)).map((o) => o.item.name);
      assert.ok(lying.includes('saddle') && (!again.chested && !e.chested || (lying.includes('chest') && lying.includes('stick'))), `${what}: what it leaves (${lying})`);
      await tick(21);
      for (const o of Object.values(serv.entities)) if (o !== player) o.destroy();
    }
    // ---- one of the version before (its gear, its chest, its owner under other names, or counted from elsewhere): all there, and once taken
    // off it nothing left of it
    const slots = (o) => o.slots.map((s) => s && `${s.count} ${s.name}`);
    if (carried) {
      const e = serv.entityFromNbt(player.world, carried.nbt.donkey), o = serv.entityFromNbt(player.world, carried.nbt.horse);
      assert.deepEqual([slots(e), slots(o), o.owner, o.attributes.movement_speed], [carried.donkey, carried.horse, player.uuid, carried.speed], `${version}: a donkey and a horse of ${carried.version}`);
      for (const one of [e, o]) one.slots.fill(null);
      const left = [e, o].map((one) => serv.entityFromNbt(player.world, serv.entityToNbt(one)));
      assert.ok(left.every((one) => one.slots.every((s) => !s)), `${version}: what is taken off one of ${carried.version} is not on it again (${left.map(slots).join(' / ')})`);
    }
    const stackOf = (name, n = 1) => new serv.PrismarineItem(mcData.itemsByName[name].id, n);
    const [donkey, horse] = ['donkey', 'horse'].map((kind) => serv.horses.spawn(kind, player.world, new Vec3(8.5, y, 8.5)));
    for (const one of [donkey, horse]) { serv.horses.own.setTamed(one, player); one.slots[0] = stackOf('saddle'); }
    donkey.chested = true;
    serv.horses.own.resizeChest(donkey);
    for (let i = 2; i < 17; i++) donkey.slots[i] = stackOf('stick', i);
    horse.slots[1] = stackOf('iron_horse_armor');
    carried = { version, nbt: { donkey: serv.entityToNbt(donkey), horse: serv.entityToNbt(horse) }, donkey: slots(donkey), horse: slots(horse), speed: horse.attributes.movement_speed };
    assert.deepEqual(bad, [], `${version}: packets its protocol does not write, or not as they are read`);
    await stop();
    process.stderr.write(`versions: ${version} (${[...told.keys()].join(', ')})\n`);
  }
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
  // (the parts in four processes, side by side; an act and a scenario of one name go together)
  if (!only && !args.includes('--vanilla')) {
    const acts = ['lives', 'saves', ...Object.keys(ACTS)];
    return inProcesses(import.meta.url, [['born'], ['versions'], acts, Object.keys(SCENARIOS).filter((name) => !acts.includes(name))]);
  }
  if (args.includes('--vanilla')) {
    const port = Number(arg('--port') ?? 27201);
    const server = await vanillaServer({ dir: path.join(scratch, 'vanilla'), port });
    server.port = port;
    const registry = h.req('prismarine-registry')('1.21.4');
    let sounds;
    try {
      for (const name of Object.keys(SCENARIOS).filter(wanted)) {
        // (what a mob chooses by itself is random: recorded until two runs are the same)
        const runs = [];
        for (;;) {
          const { d, trace, ids, stop } = await vanillaDriver(server, registry, name);
          try { await SCENARIOS[name](d); } finally { await stop(); }
          const twin = runs.find((r) => JSON.stringify(r.ids) === JSON.stringify(ids) && !sameTrace(r.trace, trace, name));
          runs.push({ trace, ids });
          process.stderr.write(`vanilla ${name}: run ${runs.length}, ${trace.length} samples${twin ? ', twice the same' : runs.length > 1 ? `: ${sameTrace(runs.at(-2).trace, trace, 'other than the one before')}` : ''}\n`);
          if (twin) { recorded.scenarios[name] = { ids, trace: pack(trace) }; writeTraces(recorded); break; }
          assert.ok(runs.length < 16, `${name}: never twice the same`);
        }
      }
      for (const name of Object.keys(ACTS).filter(wanted)) {
        const { d, stop } = await vanillaActor(server, registry, sounds ??= soundNames());
        try { await ACTS[name](d); } finally { await stop(); }
        recorded.acts[name] = d.notes;
        writeTraces(recorded);
        process.stderr.write(`vanilla ${name}: ${d.notes.length} notes\n`);
      }
      if (wanted('born')) { recorded.born = await recordBorn(server, registry); writeTraces(recorded); process.stderr.write('vanilla born\n'); }
      if (wanted('saves')) {
        const { theirs, world, open } = await recordSaves(server, registry);
        const dir = path.join(scratch, 'reads');
        fs.mkdirSync(dir, { recursive: true });
        fs.cpSync(world, path.join(dir, 'world'), { recursive: true });
        const second = await vanillaServer({ dir, port: port + 2, properties: { 'spawn-monsters': true, difficulty: 'easy' } });
        try {
          for (const c of ['tick freeze', 'forceload add 0 0 47 15']) await second.rcon.run(c);
          recorded.saves = await open(second);
        } finally { await second.stopServer(); }
        assert.ok(theirs);
        writeTraces(recorded);
        process.stderr.write('vanilla saves\n');
      }
    } finally { await server.stopServer(); }
    return;
  }
  const failures = [];
  if (wanted('lives')) process.stderr.write(`lives: ${await lives()}\n`);
  if (wanted('versions')) await versions();
  if (wanted('born')) { const wrong = await born(recorded.born); failures.push(...wrong); process.stderr.write(`born: ${wrong.length ? 'DIFFERS' : 'as the game'}\n`); }
  if (wanted('saves')) { const { wrong } = await saves(recorded.saves); failures.push(...wrong); process.stderr.write(`saves: ${wrong.length ? 'DIFFER' : 'as vanilla'}\n`); }
  for (const name of Object.keys(ACTS).filter(wanted)) {
    const { d, errors, stop } = await squidActor(name);
    // (what comes by chance once in hundreds of ticks — a hurt horse's point of health back — held still, as in the scenarios)
    const { random } = Math;
    Math.random = () => 0.99993;
    try { await ACTS[name](d); } finally { Math.random = random; await stop(); }
    const wrong = noteDifferences(d.notes, recorded.acts[name], name);
    if (errors.length) failures.push(`${name}: ${errors[0]}`);
    failures.push(...wrong);
    process.stderr.write(`${name}: ${wrong.length ? `${wrong.length} of ` : ''}${d.notes.length} acts ${wrong.length ? 'DIFFER' : 'as vanilla'}\n`);
  }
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
