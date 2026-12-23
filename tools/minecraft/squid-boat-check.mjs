#!/usr/bin/env node
// The browser's single player boats (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/vehicles/boat.js,
// driven.js, outlines.js, oldBoat.js) against the game's own: boats, rafts and those with a chest summoned, put down, driven
// and broken the same way on both servers, each one's place, motion, rotation, ground and riders read after every tick and
// compared with what a vanilla 1.21.4 server did (tools/minecraft/squid-boat-traces.json, recorded with --vanilla). Then what a
// trace does not show: (extras) the packets' other side, a world left aboard and opened again, what a chest boat holds never
// lost nor doubled, a second player aboard; (versions) the older ones.
//   node tools/minecraft/squid-boat-check.mjs <client tree> [--squid <copy>] [--only <scenario>,…] [--print]
//   node tools/minecraft/squid-boat-check.mjs <client tree> --vanilla [--port 27101]   records the traces: a scratch vanilla
//     1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1; its game frozen and stepped a tick at a time —
//     but a boat a player rides, which the game never freezes: read on the running game, slowed down
// --squid: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { CART_PACKETS, compareTraces, recordTraces, vehicleDrivers } from './squid-vehicle-drivers.mjs';
import { FLOOR_Y, squidStage } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--only', '--port', '--versions'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-boat-traces.json');
const scratch = `/tmp/orthros-scratch/squid-boat-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid') });
const { Vec3 } = h.req('vec3');
const drivers = vehicleDrivers(h, { scratch });

// ================================================================================================ the scenarios
const Y = FLOOR_Y + 1;
/** a tank of glass around still water, `deep` blocks of it over the floor */
const tank = async (d, x0, z0, x1, z1, deep = 2) => {
  await d.cmd(`fill ${x0} ${Y} ${z0} ${x1} ${Y + deep} ${z1} glass`);
  await d.cmd(`fill ${x0 + 1} ${Y} ${z0 + 1} ${x1 - 1} ${Y + deep} ${z1 - 1} air`);
  await d.cmd(`fill ${x0 + 1} ${Y} ${z0 + 1} ${x1 - 1} ${Y + deep - 1} ${z1 - 1} water`);
};
const boat = (d, tag, x, y, z, nbt = '{}', kind = 'oak_boat') => d.cart(tag, x, y, z, nbt, kind);
/** its rider(s), told apart by their tags */
const riders = (...all) => `Passengers:[${all.map(([type, tag]) => `{id:"minecraft:${type}",NoAI:1b,Health:4.0f,Tags:["${tag}"]}`).join(',')}]`;
const SCENARIOS = {
  /** in still water: put on it, dropped into it, slid along it to its side, from its bottom up; a raft, one with a chest */
  async still(d) {
    await tank(d, 0, 0, 20, 12, 3);
    await boat(d, 'a', 3.5, Y + 2.9, 3.5);
    await boat(d, 'b', 8.2, Y + 9, 3.7);
    await boat(d, 'c', 3.5, Y + 3, 9.5, '{Motion:[0.6d,0.0d,-0.1d],Rotation:[30.0f,0.0f]}', 'bamboo_raft');
    await boat(d, 'e', 13.5, Y + 0.1, 4.5, '{}', 'spruce_chest_boat');
    await boat(d, 'f', 16.5, Y + 2.2, 9.5, '{Motion:[0.0d,-0.5d,0.0d]}', 'bamboo_chest_raft');
    await d.ticks(80);
  },
  /** in a current: down a channel from its source, under a waterfall */
  async currents(d) {
    await d.cmd(`fill 1 ${Y} 1 12 ${Y + 1} 5 glass`);
    await d.cmd(`fill 2 ${Y} 2 11 ${Y + 1} 4 air`);
    for (let i = 0; i <= 7; i++) await d.cmd(`fill ${2 + i} ${Y} 2 ${2 + i} ${Y} 4 water[level=${i}]`);
    await boat(d, 'a', 3.2, Y + 1, 3.5);
    await d.cmd(`fill 16 ${Y} 1 22 ${Y + 4} 7 glass`);
    await d.cmd(`fill 17 ${Y} 2 21 ${Y + 4} 6 air`);
    await d.cmd(`fill 17 ${Y + 4} 2 21 ${Y + 4} 6 water`);
    await d.cmd(`fill 17 ${Y} 2 21 ${Y + 3} 6 water[level=8]`);
    await boat(d, 'b', 19.5, Y + 1, 4.5);
    await d.ticks(60);
  },
  /** slid along each ground: stone, the ices, slime, soul sand, honey, from one to another, a carpet, half slabs */
  async grounds(d) {
    for (const [i, block] of ['stone', 'ice', 'packed_ice', 'blue_ice', 'slime_block', 'soul_sand', 'honey_block', 'frosted_ice'].entries()) {
      const z = 2 + i * 4;
      await d.cmd(`fill 1 ${Y - 1} ${z - 1} 28 ${Y - 1} ${z + 1} ${block}`);
      await boat(d, `a${i}`, 3.5, Y, z + 0.5, '{Motion:[0.5d,0.0d,0.02d]}');
    }
    await d.cmd(`fill 1 ${Y - 1} 40 10 ${Y - 1} 42 packed_ice`);
    await boat(d, 'b', 7.5, Y + 0.3, 41.9, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.cmd(`fill 1 ${Y} 46 20 ${Y} 48 white_carpet`);
    await boat(d, 'c', 3.5, Y + 0.0625, 47.5, '{Motion:[0.7d,0.0d,0.0d]}');
    await d.cmd(`fill 1 ${Y - 1} 52 8 ${Y - 1} 54 ice`);
    await d.cmd(`fill 9 ${Y} 52 20 ${Y} 54 stone_slab`);
    await boat(d, 'e', 3.5, Y, 53.5, '{Motion:[0.7d,0.0d,0.0d]}');
    await boat(d, 'f', 12.5, Y + 0.5, 53.5, '{Motion:[0.3d,0.0d,0.1d]}');
    await d.ticks(60);
  },
  /** falls: on stone from a few heights, on slime, a bed, honey, hay, into one block of water, off an edge at speed */
  async falls(d) {
    await boat(d, 'a', 3.5, Y + 2, 3.5);
    await boat(d, 'b', 8.5, Y + 12, 3.5, '{Motion:[0.1d,0.0d,0.0d]}');
    for (const [i, block] of ['slime_block', 'red_bed', 'honey_block', 'hay_block'].entries()) {
      await d.cmd(`setblock ${3 + i * 5} ${Y} 10 ${block}`);
      await boat(d, `c${i}`, 3.5 + i * 5, Y + 6, 10.5);
    }
    await tank(d, 1, 16, 7, 22, 1);
    await boat(d, 'e', 4.5, Y + 10, 19.5);
    await d.cmd(`fill 12 ${Y} 16 16 ${Y + 1} 20 blue_ice`);
    await boat(d, 'f', 13.5, Y + 2, 18.5, '{Motion:[0.6d,0.0d,0.0d]}');
    await d.ticks(60);
    await boat(d, 'g', 25.5, Y + 40, 25.5);
    await d.ticks(50);
  },
  /** against each other: afloat side by side, one running into another, one over another; a cart into a boat, a boat into it */
  async pushes(d) {
    await tank(d, 0, 0, 20, 12, 2);
    await boat(d, 'a', 4.5, Y + 2, 4.5);
    await boat(d, 'b', 5.3, Y + 2, 4.9);
    await boat(d, 'c', 10.5, Y + 2, 9.5);
    await boat(d, 'e', 15.5, Y + 2, 9.3, '{Motion:[-0.7d,0.0d,0.0d]}');
    await boat(d, 'f', 10.7, Y + 5, 9.6);
    await d.ticks(60);
    await d.cmd(`fill 1 ${Y} 20 14 ${Y} 20 rail[shape=east_west]`);
    await d.cart('g', 2.5, Y + 0.0625, 20.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await boat(d, 'i', 8.5, Y + 0.0625, 20.6);
    await d.cart('j', 24.5, Y, 24.5, '{}');
    await boat(d, 'k', 21.5, Y, 24.4, '{Motion:[0.9d,0.0d,0.0d]}');
    await d.ticks(50);
  },
  /** who gets in: a pig, a cow, a villager, not one too wide nor a fish; two at most, one beside a chest; their seats */
  async mobs(d) {
    await d.cmd('difficulty easy');
    await d.cmd('time set 18000');
    for (const [i, type] of ['pig', 'villager', 'skeleton', 'iron_golem', 'cod', 'squid', 'chicken', 'horse', 'sniffer'].entries()) {
      const x = 3.5 + (i % 5) * 6, z = 3.5 + Math.floor(i / 5) * 6;
      await boat(d, `b${i}`, x, Y, z, `{Rotation:[${i * 37}.0f,0.0f]}`);
      await d.mob(`m${i}`, type, x + 0.8, Y, z + 0.3, ',Health:3.0f');
    }
    await d.ticks(12);
    for (const [i, [kind, all]] of [['oak_boat', ['pig', 'cow']], ['oak_boat', ['zombie', 'sheep']], ['bamboo_raft', ['villager', 'chicken']], ['oak_chest_boat', ['pig']], ['bamboo_chest_raft', ['skeleton']]].entries()) {
      const x = 3.5 + i * 6, z = 20.5;
      await boat(d, `c${i}`, x, Y, z, `{Rotation:[${20 + i * 61}.0f,0.0f],${riders(...all.map((type, j) => [type, `r${i}${j}`]))}}`, kind);
      for (const [j] of all.entries()) await d.track(`r${i}${j}`);
      await d.mob(`n${i}`, 'pig', x + 0.9, Y, z + 0.2, ',Health:3.0f');
    }
    await d.ticks(12);
    await d.cmd('time set 6000');
    await d.cmd('difficulty peaceful');
  },
  /** over a column of bubbles, up (soul sand) and down (magma), empty and with a pig aboard: 60 ticks, then thrown up or sunk */
  async bubbles(d) {
    for (const [i, [ground, drag]] of [['soul_sand', false], ['magma_block', true], ['soul_sand', false], ['magma_block', true]].entries()) {
      const z = 1 + i * 8;
      await tank(d, 0, z, 8, z + 6, 3);
      await d.cmd(`fill 1 ${Y - 1} ${z + 1} 7 ${Y - 1} ${z + 5} ${ground}`);
      await d.cmd(`fill 1 ${Y} ${z + 1} 7 ${Y + 2} ${z + 5} bubble_column[drag=${drag}]`);
      await boat(d, `a${i}`, 4.5, Y + 2.8, z + 3.5, i > 1 ? `{${riders(['pig', `r${i}`])}}` : '{}');
      if (i > 1) await d.track(`r${i}`);
    }
    await d.ticks(110);
  },
  /** under water: kept down by a roof, its riders put out after three seconds */
  async sinking(d) {
    await tank(d, 0, 0, 10, 8, 4);
    await d.cmd(`fill 1 ${Y + 2} 1 9 ${Y + 2} 7 stone`);
    await boat(d, 'a', 4.5, Y + 0.5, 4.5, `{${riders(['pig', 'p'], ['cow', 'c'])}}`);
    await d.track('p');
    await d.track('c');
    await d.ticks(75);
  },
  /** lily pads in its way: broken, left */
  async lilies(d) {
    await d.cmd('kill @e[type=item]');
    await tank(d, 0, 0, 14, 6, 1);
    for (const x of [5, 7, 8]) await d.cmd(`setblock ${x} ${Y + 1} 3 lily_pad`);
    await d.watch([[5, Y + 1, 3], [7, Y + 1, 3], [8, Y + 1, 3]]);
    await boat(d, 'a', 2.5, Y + 1, 3.5, '{Motion:[0.9d,0.0d,0.0d]}');
    await d.ticks(20);
    await d.items('what is left');
    await d.cmd('kill @e[type=item]');
  },
  /** what it goes through: a cobweb, honey's side slid down, a cactus, a fire, lava, powder snow */
  async hazards(d) {
    await d.cmd(`setblock 20 ${Y + 1} 3 cobweb`);
    await boat(d, 'b', 20.5, Y + 4, 3.5);
    await d.cmd(`fill 3 ${Y} 12 3 ${Y + 4} 14 honey_block`);
    await boat(d, 'c', 4.7, Y + 4, 13.5, '{Motion:[-0.2d,0.0d,0.0d]}');
    await d.cmd(`setblock 12 ${Y - 2} 13 stone`);
    await d.cmd(`setblock 12 ${Y - 1} 13 sand`);
    await d.cmd(`setblock 12 ${Y} 13 cactus`);
    await boat(d, 'e', 14.4, Y, 13.5, '{Motion:[-0.4d,0.0d,0.0d]}');
    await d.cmd(`setblock 20 ${Y - 1} 13 netherrack`);
    await d.cmd(`setblock 20 ${Y} 13 fire`);
    await boat(d, 'f', 20.5, Y, 13.5);
    await d.cmd(`fill 3 ${Y} 20 7 ${Y} 24 glass`);
    await d.cmd(`fill 4 ${Y} 21 6 ${Y} 23 lava`);
    await boat(d, 'g', 5.5, Y + 2, 22.5);
    await d.cmd(`fill 12 ${Y} 21 15 ${Y + 1} 24 powder_snow`);
    await boat(d, 'i', 13.5, Y + 3, 22.5);
    await boat(d, 'j', 23.5, Y + 0.2, 22.5, '{Motion:[3.2d,0.0d,0.0d]}');
    await d.cmd(`setblock 27 ${Y} 22 cobweb`);
    await d.ticks(50);
    await d.cmd('kill @e[type=item]');
  },
  /** put down by hand: on the water, on the ground, on the ice, on grass, against a wall and under a block (no room), in the
   * water from under it, too far, over another one; its name kept, the way the player looks */
  async placing(d) {
    await tank(d, 0, 0, 12, 8, 2);
    let n = 0;
    const put = async (item, from, yaw, pitch, near) => {
      await d.useItem(item, from, yaw, pitch);
      if (near) await d.trackNew(`n${n++}`, item.replace(/\[.*/, ''), near);
      await d.count('oak_boat', 'birch_boat', 'bamboo_raft', 'cherry_chest_boat');
      await d.sample(`put ${item} ${from} ${yaw} ${pitch}`);
    };
    await put('oak_boat', [3.5, Y + 3, 4.5], -90, 55, [5.5, Y + 2, 4.5]);
    await put('birch_boat', [9.2, Y + 4, 2.1], 33.5, 71, [8.9, Y + 2, 3]);
    await put('bamboo_raft', [20.5, Y, 4.5], 123.4, 40, [19, Y, 3.5]);
    await d.cmd(`fill 18 ${Y - 1} 10 24 ${Y - 1} 14 blue_ice`);
    await put('cherry_chest_boat', [20.5, Y, 12.5], -75, 35, [22.5, Y, 12.9]);
    await d.cmd(`setblock 5 ${Y} 20 short_grass`);
    await d.cmd(`setblock 8 ${Y} 20 oak_fence`);
    await d.cmd(`setblock 11 ${Y} 20 snow[layers=4]`);
    await put('oak_boat', [5.5, Y, 17.5], 0, 25, [5.5, Y + 0.6, 20.2]);
    await put('oak_boat', [8.5, Y + 1.2, 17.5], 0, 35);
    await put('oak_boat', [11.5, Y, 17.5], 0, 25, [11.5, Y + 0.4, 20.2]);
    // (against a wall, under a roof: no room; the sky; past the reach; from within the water; over another)
    await d.cmd(`fill 18 ${Y} 20 22 ${Y + 2} 20 stone`);
    await put('oak_boat', [20.5, Y, 17.5], 0, 10);
    await put('oak_boat', [20.5, Y, 17.5], 0, 60);
    await put('oak_boat', [20.5, Y, 25.5], 0, -40);
    await put('oak_boat', [20.5, Y, 25.5], 0, 15);
    await put('oak_boat', [3.5, Y, 4.5], 90, 20);
    await put('oak_boat', [20.4, Y, 1.3], -5, 32);
    await d.ticks(10);
  },
  /** by dispensers: over the water, in it, up and down, with none (thrown out) */
  async dispensers(d) {
    await tank(d, 4, 0, 12, 8, 2);
    const power = [];
    const put = async (x, y, z, facing, item) => {
      await d.cmd(`setblock ${x} ${y} ${z} dispenser[facing=${facing}]`);
      await d.fill([x, y, z], item);
      power.push([x, y + (facing === 'up' ? 0 : 1), z + (facing === 'up' ? 1 : 0)]);
    };
    await put(4, Y + 2, 2, 'east', 'oak_boat');
    await put(4, Y + 1, 5, 'east', 'birch_chest_boat');
    await put(12, Y + 2, 4, 'west', 'bamboo_raft');
    await put(8, Y + 3, 8, 'north', 'oak_boat');
    await put(8, Y + 3, 2, 'down', 'dark_oak_boat');
    await put(20, Y, 4, 'east', 'oak_boat');
    for (const p of power) await d.cmd(`setblock ${p.join(' ')} redstone_block`);
    await d.ticks(5);
    await d.trackNew('a', 'oak_boat', [5.75, Y + 2.5, 2.5]);
    await d.trackNew('b', 'birch_chest_boat', [5.75, Y + 2.5, 5.5]);
    await d.trackNew('c', 'bamboo_raft', [11.25, Y + 2.5, 4.5]);
    await d.trackNew('e', 'dark_oak_boat', [8.5, Y + 2.4, 2.5]);
    await d.count('oak_boat', 'birch_chest_boat', 'bamboo_raft', 'dark_oak_boat');
    await d.ticks(25);
    await d.items('thrown out');
    await d.cmd('kill @e[type=item]');
  },
  /** broken by hand: what each leaves, its name on it; at once in creative; without the entity_drops rule; a push */
  async breaking(d) {
    await d.cmd('kill @e[type=item]');
    await d.cmd('gamemode survival Testeur');
    await boat(d, 'a', 4.5, Y, 4.5, '{CustomName:\'"Mouette"\'}', 'jungle_boat');
    await boat(d, 'b', 12.5, Y, 4.5, '{Items:[{Slot:3b,id:"minecraft:stone",count:64},{Slot:9b,id:"minecraft:apple",count:7}]}', 'mangrove_chest_boat');
    await boat(d, 'c', 20.5, Y, 4.5, '{}', 'bamboo_raft');
    await d.ticks(14);
    await d.attack('a', { from: 2.5 });
    await d.ticks(8);
    await d.attack('a', { from: 2.5, look: [0, 20], sprint: true });
    await d.ticks(14);
    await d.hold('iron_sword');
    await d.ticks(14);
    await d.attack('a', { from: 2.5 });
    await d.items('a boat');
    await d.cmd('kill @e[type=item]');
    await d.ticks(14);
    await d.attack('b', { from: 2.5 });
    await d.items('one with a chest');
    await d.cmd('kill @e[type=item]');
    await d.cmd('gamerule doEntityDrops false');
    await boat(d, 'e', 26.5, Y, 4.5, '{Items:[{Slot:3b,id:"minecraft:stone",count:64}]}', 'oak_chest_boat');
    await d.ticks(14);
    await d.attack('c', { from: 2.5 });
    await d.ticks(14);
    await d.attack('e', { from: 2.5 });
    await d.items('without entity_drops');
    await d.cmd('gamerule doEntityDrops true');
    await d.cmd('kill @e[type=item]');
    await d.cmd('gamemode creative Testeur');
    await boat(d, 'f', 12.5, Y, 14.5, '{}', 'oak_boat');
    await d.ticks(1);
    await d.attack('f', { from: 2.5 });
    await d.items('in creative');
    await d.hold('air');
  },
  /** what they hold: a hopper under one with a chest and one over it */
  async hoppers(d) {
    await d.cmd(`setblock 5 ${Y - 1} 5 hopper[facing=down]`);
    await boat(d, 'a', 5.5, Y, 5.5, '{Items:[{Slot:3b,id:"minecraft:apple",count:4},{Slot:8b,id:"minecraft:bread",count:2}]}', 'oak_chest_boat');
    await d.cmd(`setblock 12 ${Y + 1} 5 hopper[facing=down]`);
    await d.fill([12, Y + 1, 5], 'carrot', 6);
    await boat(d, 'b', 12.5, Y, 5.5, '{Items:[{Slot:0b,id:"minecraft:apple",count:4}]}', 'bamboo_chest_raft');
    await d.slots([[5, Y - 1, 5], [12, Y + 1, 5]]);
    await d.ticks(70);
  },
  /** driven by the moves its rider's client sends: along the water, turned, into the wall (sent back), up on the shore, faster
   * than any, down a fall; where the server has its rider each tick, and where it gets off */
  async driven(d) {
    await tank(d, 0, 0, 24, 12, 2);
    await boat(d, 'a', 3.5, Y + 1.53, 4.5);
    await d.stand([3.5, Y + 2, 6.5]);
    await d.ticks(80);
    await d.live();
    await d.mount('a', { stay: true });
    await d.trackPlayer();
    await d.ticks(2);
    const y = Y + 1.63;
    let x = 3.5, z = 4.5;
    for (let i = 0; i < 12; i++) {
      x += 0.03 * i;
      z += 0.01 * i;
      await d.drive(x, y + 0.01 * (i % 3), z, -80 + i * 3);
      await d.ticks(1);
    }
    // (into the glass, out of it all, two in a tick)
    await d.drive(x, y, -0.2, -20);
    await d.ticks(1);
    await d.drive(x + 30, y, z, 10);
    await d.ticks(1);
    await d.drive(x + 0.3, y, z, 200);
    await d.drive(x + 0.6, y, z + 0.1, 190);
    await d.ticks(2);
    await d.keys({}, { yaw: 77.5, pitch: 0 });
    await d.sneak();
    await d.ticks(4);
    await d.frozen();
  },
  /** where one gets off: beside the shore, on it, against walls, under a low roof, on a slab, over the water, on a cactus */
  async dismounts(d) {
    await tank(d, 0, 0, 12, 12, 1);
    await d.cmd(`fill 1 ${Y} 1 11 ${Y} 3 stone`);
    await d.cmd(`fill 20 ${Y} 1 20 ${Y + 2} 5 stone`);
    await d.cmd(`fill 24 ${Y + 1} 8 28 ${Y + 1} 12 stone_slab[type=top]`);
    await d.cmd(`fill 16 ${Y} 14 20 ${Y} 18 stone_slab`);
    await d.live();
    const places = [[5.5, Y + 0.7, 4.8, 180, 0], [5.5, Y + 0.7, 7.5, 0, 90], [18.9, Y, 3.5, -90, 10], [18.9, Y, 3.5, 35, 10], [26.5, Y, 14.2, 180, 40], [18.2, Y, 12.6, -20, 0], [18.5, Y + 0.5, 16.5, 65.5, 300], [11.2, Y + 1, 8.5, -90, 200]];
    for (const [i, [x, y, z, yaw, turned]] of places.entries()) {
      await d.stand([x, y + 1.51, z + 0.55]);
      await d.sample('live');
      await boat(d, `a${i}`, x, y, z, `{Rotation:[${turned}.0f,0.0f]}`, i === 4 ? 'bamboo_raft' : i === 5 ? 'oak_chest_boat' : 'oak_boat');
      await d.ticks(1);
      await d.mount(`a${i}`, { stay: true });
      if (!i) await d.trackPlayer();
      await d.keys({}, { yaw, pitch: 0 });
      await d.ticks(2);
      await d.sneak();
      await d.ticks(2);
      await d.cmd(`kill @e[tag=a${i}]`);
      await d.ticks(1);
    }
    await d.frozen();
  },
  /** what a player nearby is told: a boat's spawn, its moves, its shake, its paddles, its bubbles, its riders, its chest's window */
  async network(d) {
    await tank(d, 0, 0, 12, 8, 2);
    await d.cmd(`fill 8 ${Y - 1} 1 11 ${Y - 1} 7 soul_sand`);
    await d.cmd(`fill 8 ${Y} 1 11 ${Y + 1} 7 bubble_column[drag=false]`);
    await d.stand([2.5, Y + 2, 6.5]);
    await d.live();
    await d.packets();
    await boat(d, 'a', 4.5, Y + 2, 4.5, '{Motion:[0.25d,0.0d,0.0d]}');
    await d.ticks(9);
    await d.cmd('gamemode survival Testeur');
    await d.attack('a', { stay: true });
    await d.ticks(3);
    await d.cmd('gamemode creative Testeur');
    await boat(d, 'b', 3.5, Y + 2, 4.5, `{Rotation:[90.0f,0.0f],CustomName:'"Cale"',Items:[{Slot:2b,id:"minecraft:apple",count:5}]}`, 'cherry_chest_boat');
    await d.ticks(5);
    await d.mount('b', { stay: true });
    await d.ticks(4);
    await d.paddles(true, false);
    await d.ticks(4);
    await d.paddles(true, true);
    await d.drive(3.2, Y + 1.6, 4.5, 100);
    await d.ticks(5);
    await d.openInventory();
    await d.ticks(2);
    await d.sneak();
    await d.ticks(3);
    await d.cmd('kill @e[type=cherry_chest_boat]');
    await d.ticks(60);
    await d.frozen();
  }
};

// ================================================================================================
async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const only = arg('--only')?.split(',');
  const names = Object.keys(SCENARIOS).filter((n) => !only || only.includes(n));
  if (args.includes('--vanilla')) {
    const server = await vanillaServer({ dir: path.join(scratch, 'vanilla'), port: Number(arg('--port') ?? 27101) });
    try {
      await recordTraces(h, drivers, { server, scenarios: SCENARIOS, names, file: TRACES, by: 'squid-boat-check.mjs' });
    } finally { await server.stopServer(); }
    return;
  }
  const failures = await compareTraces(drivers, { scenarios: SCENARIOS, names, file: TRACES, print: args.includes('--print') });
  assert.deepEqual(failures, [], `Space Squid's boats are not the game's:\n${failures.join('\n')}`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-boat-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-boat-check FAILED: ${err?.stack ?? err}\n(kept in ${scratch})\n`);
  process.exit(1);
});
