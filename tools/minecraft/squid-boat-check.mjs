#!/usr/bin/env node
// The browser's single player boats (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/vehicles/boat.js,
// driven.js, outlines.js, oldBoat.js) against the game's own: boats, rafts and those with a chest summoned, put down, driven
// and broken the same way on both servers, each one's place, motion, rotation, ground and riders read after every tick and
// compared with what a vanilla 1.21.4 server did (tools/minecraft/squid-boat-traces.json, recorded with --vanilla). Then what a
// trace does not show: (extras) the packets' other side, a world left aboard and opened again, what a chest boat holds never
// lost nor doubled, a second player aboard; (client) a boat driven by the client's own physics into what floats in its way,
// teleported under its driver, turned with a pig in it; (versions) the older ones.
//   node tools/minecraft/squid-boat-check.mjs <client tree> [--squid <copy>] [--only <scenario>,…] [--print]
//   node tools/minecraft/squid-boat-check.mjs <client tree> --vanilla [--port 27101]   records the traces: a scratch vanilla
//     1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1; its game frozen and stepped a tick at a time —
//     but a boat a player rides, which the game never freezes: read on the running game, slowed down
// --squid: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inProcesses, loadSquid, sleep, until } from './squid-harness.mjs';
import { CART_PACKETS, compareTraces, recordTraces, vehicleDrivers } from './squid-vehicle-drivers.mjs';
import { FLOOR_Y, playerActions, useCommand } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--only', '--port', '--versions'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-boat-traces.json');
const scratch = `/tmp/orthros-scratch/squid-boat-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid'), physics: true });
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
  /** on a lead: tied to a fence as it was saved, near it, pulled, too far (the lead falls), going away, on the ground, in a
   * current; a player's put on, held at a distance, taken back */
  async leashed(d) {
    await tank(d, 0, 0, 30, 12, 2);
    const fence = async (x, y, z) => { await d.cmd(`setblock ${x} ${y} ${z} oak_fence`); return `leash:[I;${x},${y},${z}]`; };
    await boat(d, 'a', 4.5, Y + 2, 3.5, `{${await fence(8, Y + 3, 0)}}`);
    await boat(d, 'b', 10.5, Y + 2, 3.7, `{${await fence(18, Y + 3, 0)}}`);
    await boat(d, 'c', 6.5, Y + 2, 9.5, `{${await fence(18, Y + 3, 12)}}`);
    await boat(d, 'e', 20.5, Y + 2, 9.5, `{${await fence(22, Y + 3, 12)},Motion:[0.9d,0.0d,-0.1d]}`, 'birch_chest_boat');
    await boat(d, 'f', 4.5, Y + 4, 20.5, `{${await fence(12, Y, 20)}}`, 'bamboo_raft');
    await d.cmd(`fill 19 ${Y} 18 31 ${Y + 1} 22 glass`);
    await d.cmd(`fill 20 ${Y} 19 30 ${Y + 1} 21 air`);
    for (let i = 0; i <= 7; i++) await d.cmd(`fill ${20 + i} ${Y} 19 ${20 + i} ${Y} 21 water[level=${i}]`);
    await boat(d, 'g', 21.2, Y + 1, 20.5, `{${await fence(19, Y + 2, 20)}}`);
    await d.ticks(80);
    await d.items('what lies there');
    await d.stand([8.5, Y, 32.5]);
    await boat(d, 'h', 8.5, Y, 30.5);
    await d.ticks(3);
    await d.interact('h', { item: 'lead', from: [8.5, Y, 32.5] });
    await d.stand([8.5, Y, 38.5]);
    await d.ticks(30);
    await d.stand([14.5, Y, 34.5]);
    await d.ticks(10);
    await d.interact('h', { from: [8.5, Y, 35.3] });
    await d.ticks(10);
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
  /** which way its riders look as it turns — a /tp turns them with it, its driver's moves do not —: within 105 degrees of its bow,
   * a breeze as it likes; an animal's head to one side in a full one; a foal, one alone, one that is left alone */
  async turned(d) {
    const all = [['oak_boat', ['pig']], ['oak_boat', ['cow', 'zombie']], ['bamboo_raft', ['villager', 'chicken']], ['oak_chest_boat', ['sheep']], ['oak_boat', ['breeze']], ['spruce_boat', ['horse', 'husk']]];
    await d.cmd('difficulty easy');
    await d.cmd('time set 18000');
    const rider = (type, tag) => `{id:"minecraft:${type}",NoAI:1b,Health:3.0f,Rotation:[20.0f,0.0f],Tags:["${tag}"]${type === 'horse' ? ',Age:-20000' : ''}}`;
    for (const [i, [kind, types]] of all.entries()) await boat(d, `b${i}`, 3.5 + i * 4, Y, 4.5, `{Passengers:[${types.map((type, j) => rider(type, `r${i}${j}`))}]}`, kind);
    const mobs = all.flatMap(([, types], i) => types.map((_, j) => `r${i}${j}`));
    for (const tag of mobs) await d.track(tag);
    await d.ticks(4);
    await d.looks('as they were', ...mobs);
    for (const yaw of [60, 130, 200.5, -100, 0]) {
      for (const [i] of all.entries()) await d.cmd(`tp @e[tag=b${i}] ${3.5 + i * 4} ${Y} 4.5 ${yaw} 0`);
      await d.ticks(4);
      await d.looks(`turned to ${yaw}`, ...mobs);
    }
    await d.cmd(`tp @e[tag=r11] 7.5 ${Y} 9.5`);
    await d.ticks(4);
    await d.looks('one got off', ...mobs.filter((tag) => tag !== 'r11'));
    await tank(d, 0, 16, 24, 28, 2);
    await d.stand([3.5, Y + 2, 22.5]);
    await d.live(4);
    const riders = [['pig', 'p'], ['breeze', 'w']];
    for (const [i, [type, tag]] of riders.entries()) {
      const y = Y + 1.6, z = 20.5 + i * 3;
      await boat(d, `d${i}`, 3.5, y, z, `{Rotation:[-90.0f,0.0f],Passengers:[${rider(type, tag)}]}`);
      await d.ticks(2);
      await d.mount(`d${i}`, { stay: true });
      await d.ticks(4);
      await d.looks('driven', tag);
      for (const yaw of [-60, -20, 40, 100, 140, -170, -120]) {
        await d.drive(3.5, y, z, yaw);
        await d.ticks(1);
      }
      await d.ticks(4);
      await d.looks('turned by its driver', tag);
      await d.sneak();
      await d.ticks(5);
      await d.looks('without it', tag);
    }
    await d.frozen();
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
  /** on plates and a tripwire, moved by pistons — aside, up, thrown by slime —, blown away (what cannot be hurt: in the open,
   * behind a wall) */
  async moved(d) {
    for (const [i, plate] of ['oak_pressure_plate', 'stone_pressure_plate', 'light_weighted_pressure_plate'].entries()) await d.cmd(`setblock ${3 + i * 6} ${Y} 3 ${plate}`);
    await d.cmd(`setblock 20 ${Y} 3 tripwire_hook[facing=east,attached=true]`);
    await d.cmd(`fill 21 ${Y} 3 23 ${Y} 3 tripwire[attached=true,east=true,west=true]`);
    await d.cmd(`setblock 24 ${Y} 3 tripwire_hook[facing=west,attached=true]`);
    await d.cmd(`setblock 19 ${Y} 3 stone`);
    await d.cmd(`setblock 25 ${Y} 3 stone`);
    for (const [i, facing] of ['east', 'up'].entries()) await d.cmd(`setblock ${3 + i * 8} ${Y} 12 piston[facing=${facing}]`);
    await d.cmd(`setblock 20 ${Y} 12 sticky_piston[facing=up]`);
    await d.cmd(`setblock 20 ${Y + 1} 12 slime_block`);
    await d.watch([[3, Y, 3], [9, Y, 3], [15, Y, 3], [22, Y, 3], [24, Y, 3]]);
    for (let i = 0; i < 3; i++) await boat(d, `a${i}`, 3.9 + i * 6, Y + 0.3, 3.9);
    await boat(d, 'b', 22.5, Y + 1, 3.6);
    await boat(d, 'c', 4.8, Y, 12.6);
    await boat(d, 'e', 11.6, Y + 1, 12.4);
    await boat(d, 'f', 20.5, Y + 2, 12.5);
    await d.ticks(8);
    const power = [[3, Y, 13], [11, Y, 13], [20, Y, 13]];
    for (const p of power) await d.cmd(`setblock ${p.join(' ')} redstone_block`);
    await d.ticks(25);
    for (const p of power) await d.cmd(`setblock ${p.join(' ')} air`);
    await d.ticks(10);
    await d.cmd(`fill 0 ${Y - 1} 24 31 ${Y - 1} 48 obsidian`);
    const kept = '{Invulnerable:1b}';
    await boat(d, 'g', 12.4, Y, 33.1, kept);
    await d.cmd(`fill 6 ${Y} 35 7 ${Y} 38 obsidian`);
    await boat(d, 'i', 5.2, Y, 36.6, kept, 'bamboo_chest_raft');
    await boat(d, 'j', 9.6, Y + 2.2, 37.3, kept);
    await d.cart('t', 10.5, Y, 36.5, '{fuse:3,explosion_speed_factor:0.0f}', 'tnt_minecart');
    await d.ticks(25);
  },
  /** pushed by a piston against another boat, a cow, a wall, off its water; a fence pushed from under a lead's knot */
  async pistons(d) {
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 3 ${Y} ${z} piston[facing=east]`);
    await boat(d, 'a', 4.72, Y, 4.5);
    await boat(d, 'b', 6.3, Y, 4.5);
    await boat(d, 'c', 4.72, Y, 10.5, '{}', 'bamboo_chest_raft');
    await d.cmd(`summon cow 6.3 ${Y} 10.5 {NoAI:1b,Tags:["cow"]}`);
    await d.track('cow');
    await d.cmd(`setblock 6 ${Y} 16 stone_slab`);
    await boat(d, 'e', 4.9, Y, 16.6);
    await d.cmd(`setblock 4 ${Y} 22 oak_fence`);
    await boat(d, 'f', 6.5, Y, 25.3, `{leash:[I;4,${Y},22]}`);
    await d.count('item', 'leash_knot');
    await d.ticks(4);
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 2 ${Y} ${z} redstone_block`);
    await d.ticks(12);
    for (const z of [4, 10, 16, 22]) await d.cmd(`setblock 2 ${Y} ${z} air`);
    await d.ticks(8);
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
  /** driven into another one: pushed on its way, its place refused */
  async against(d) {
    await tank(d, 0, 0, 20, 12, 2);
    await d.stand([4.5, Y + 2, 6.5]);
    await d.live();
    await boat(d, 'b', 8.5, Y + 1.6, 4.9);
    await boat(d, 'a', 4.5, Y + 1.6, 4.5, '{Rotation:[-90.0f,0.0f]}');
    await d.ticks(20);
    await d.mount('a', { stay: true });
    await d.ticks(2);
    for (let i = 1; i <= 12; i++) {
      await d.drive(4.5 + Math.min(i * 0.25, 2.62), Y + 1.52, 4.5, -90);
      await d.ticks(1);
    }
    await d.drive(7.4, Y + 1.52, 4.5, -90);
    await d.ticks(4);
    await d.frozen();
  },
  /** /tp of the boat a player drives: what its client is told at once, turned or not */
  async teleported(d) {
    await tank(d, 0, 0, 30, 12, 2);
    await d.stand([4.5, Y + 2, 6.5]);
    await d.live();
    await d.packets();
    await boat(d, 'a', 4.5, Y + 1.6, 4.5);
    await d.ticks(4);
    await d.mount('a', { stay: true });
    await d.trackPlayer();
    await d.ticks(4);
    await d.cmd(`tp @e[tag=a] 24.5 ${Y + 1.6} 6.5`);
    await d.ticks(5);
    await d.cmd(`tp @e[tag=a] 6.5 ${Y + 1.6} 6.5 100 0`);
    await d.ticks(4);
    await d.sneak();
    await d.ticks(2);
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

// ================================================================================================ what a trace does not show
const steps = (serv) => async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };
const at = (x, y, z) => new Vec3(x, y, z);
/** a world of superflat's with a pool of still water, 3 to 13 on each side, `y` its surface */
const POOL = 60;
const open = async (folder, options = {}, y = POOL, joined = {}) => {
  const w = await h.start(folder, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 8, 'max-players': 2, savingInterval: undefined, ...options }, (serv) => serv.stopTickInterval(), joined);
  const { serv, bot, player } = w, { mcData } = serv;
  if (mcData.version['>=']('1.21.2')) playerActions(bot, Vec3);
  const warned = [];
  serv.warn = (m) => warned.push(String(m));
  const flat = serv.supportFeature('theFlattening');
  const set = (x, by, z, name) => { const b = mcData.blocksByName[name]; return serv.setBlock(player.world, at(x, by, z), name === 'air' ? 0 : flat ? b.defaultState : b.id << 4); };
  const item = (name, count = 1) => new serv.PrismarineItem(mcData.itemsByName[name].id, count);
  const boats = () => [...serv.vehicles.all];
  return {
    ...w, warned, mcData, set, item, boats, tick: steps(serv),
    async pool() {
      for (let x = 2; x <= 14; x++)
        for (let z = 2; z <= 14; z++) {
          await set(x, y - 2, z, 'stone');
          await set(x, y - 1, z, x === 2 || z === 2 || x === 14 || z === 14 ? 'stone' : 'water');
        }
    },
    async use(e, { mouse = 0, sneaking = false, by = bot } = {}) { by._client.write('use_entity', { target: e.id, mouse, hand: 0, sneaking, x: 0, y: 0, z: 0 }); await sleep(30); },
    async drive(x, by, z, yaw = 0, by_ = bot) { by_._client.write('vehicle_move', { x, y: by, z, yaw, pitch: 0, onGround: false }); await sleep(20); },
    async sneak(who = player, by = bot) {
      const { version } = mcData;
      if (version['<']('1.21.2')) by._client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 2 });
      else if (version['>=']('1.21.6')) by._client.write('player_input', { inputs: { shift: true } });
      else by._client.write('entity_action', { entityId: who.id, actionId: 'start_sneaking', jumpBoost: 0 });
      await sleep(30);
      await steps(serv)(1);
      await sleep(30);
      who.crouching = false;
    },
    /** how many of each item there are: in the player's inventory, on the ground, in the boats */
    sums() {
      const all = {};
      for (const i of [...player.inventory.slots, ...Object.values(serv.entities).filter((e) => /^item$/i.test(e.name)).map((e) => e.item), ...boats().flatMap((b) => b.slots ?? [])]) if (i) all[i.name] = (all[i.name] ?? 0) + i.count;
      return all;
    }
  };
};
/** A world left aboard and opened again, with a pig aboard; a chest boat's window by the inventory key and by sneaking, what
 * it holds after a page closed without leaving the world; two players aboard, the driver leaving, the world closed on both */
async function extras() {
  const folder = path.join(scratch, 'extras');
  let w = await open(folder);
  await w.pool();
  await w.player.teleport(at(8.5, POOL + 1, 8.5));
  await sleep(300);
  // ---- put down on the water by hand, its stack shrunk in survival; got on, a pig after; driven, the distance counted
  w.player.gameMode = 0;
  w.player.inventory.updateSlot(36, w.item('oak_boat'));
  w.player.heldItemSlot = 0;
  w.bot._client.write('use_item', { hand: 0, sequence: 1, rotation: { x: 0, y: 60 } });
  await until('a boat on the water', () => w.boats().length === 1);
  const [boat_] = w.boats();
  assert.equal(w.player.inventory.slots[36], null, 'its item gone from the hand');
  await w.tick(30);
  await w.use(boat_);
  assert.equal(w.player.vehicle, boat_, 'got on');
  const pig = w.serv.spawnMob(w.mcData.entitiesByName.pig.id, w.player.world, boat_.position);
  assert.ok(w.serv.vehicles.startRiding(pig, boat_), 'a pig after');
  await w.tick();
  const before = w.player.stats?.custom?.boat_one_cm ?? 0;
  const { y } = boat_.position;
  for (let i = 1; i <= 10; i++) { await w.drive(8.5 - i * 0.2, y, boat_.position.z, 90); await w.tick(); }
  assert.ok(Math.abs(boat_.position.x - 6.5) < 1e-9 && Math.abs(w.player.position.x - (6.5 - 0.2)) < 1e-6, `driven (${boat_.position}, ${w.player.position})`);
  await w.serv.saveEverything();
  const place = boat_.position.clone(), { uuid } = boat_;
  await w.stop();
  w = await open(folder);
  await until('aboard again', () => w.player.vehicle?.vehicleKind === 'oak_boat');
  await sleep(200);
  assert.deepEqual(w.boats().map((b) => [b.uuid, b.passengers.map((p) => p.name ?? p.type).length, b.passengers[0].type]), [[uuid, 2, 'player']], 'the same boat, once, its driver first');
  assert.ok(w.player.vehicle.position.distanceTo(place) < 1e-9, 'where it was');
  await w.tick(3);
  await w.drive(6.6, y, place.z, 90);
  assert.equal(w.player.vehicle.position.x, 6.6, 'driven at once');
  // ---- off it by its shore, on the ground; its boat stays with its pig, saved in the world
  await w.drive(4.2, y, place.z, 90);
  await w.tick(2);
  w.bot._client.write('look', { yaw: 90, pitch: 0, flags: { onGround: false, hasHorizontalCollision: false } });
  await sleep(20);
  await w.sneak();
  assert.ok(!w.player.vehicle && Math.abs(w.player.position.y - POOL) < 1e-6 && w.player.position.x < 3, `on the shore (${w.player.position})`);
  process.stderr.write('extras: put on the water, driven with a pig aboard, left and opened again aboard, off on the shore\n');

  // ---- a chest boat: opened by sneaking, by the inventory key aboard; what is put in it in one place after a page closed
  const cargo = w.serv.vehicles.spawn('birch_chest_boat', w.player.world, at(8.5, y, 8.5));
  await w.player.teleport(at(8.5, POOL + 1, 9.5));
  await sleep(100);
  await w.tick(5);
  w.player.inventory.updateSlot(9, w.item('diamond', 64));
  await w.use(cargo, { sneaking: true });
  await until('its window', () => w.bot.currentWindow);
  assert.ok(!w.player.vehicle, 'not aboard by sneaking');
  await w.bot.clickWindow(27, 0, 1);
  await until('the diamonds in it', () => cargo.slots[0]?.count === 64);
  w.player.customWindow.close();
  w.player.crouching = false;
  await sleep(50);
  await w.use(cargo);
  assert.equal(w.player.vehicle, cargo, 'aboard');
  await w.tick(2);
  w.bot._client.write('entity_action', { entityId: w.player.id, actionId: 'open_inventory', jumpBoost: 0 });
  await until('its window by the inventory key', () => w.bot.currentWindow?.slots[0]?.count === 64);
  w.player.customWindow.close();
  await w.drive(9.5, y, 8.5, 0);
  await w.tick(1);
  await sleep(2500);
  // (the world's files as they are: a page closed)
  const crashed = `${folder}-crash`;
  fs.cpSync(folder, crashed, { recursive: true });
  await w.stop();
  w = await open(crashed);
  await until('aboard after the crash', () => w.player.vehicle?.vehicleKind === 'birch_chest_boat');
  await sleep(200);
  assert.equal(w.sums().diamond, 64, 'its diamonds once');
  assert.equal(w.boats().length, 2, 'each boat once');
  const aboard = w.player.vehicle;
  await w.serv.hurt(aboard, 5, { cause: 'cactus' });
  assert.ok(aboard.removed && !w.player.vehicle, 'broken under its rider');
  assert.deepEqual([w.sums().diamond, w.sums().birch_chest_boat], [64, 1], 'what it held and its item on the ground, once');
  for (const e of Object.values(w.serv.entities)) if (e.name === 'item') e.destroy();
  process.stderr.write('extras: a chest boat opened sneaking and aboard, a page closed, broken: nothing lost nor doubled\n');

  // ---- two players: the seats, whose moves count, the driver leaving; the world closed on both
  const guest = await w.join('Invite');
  playerActions(guest.bot, Vec3);
  const two = w.serv.vehicles.spawn('cherry_boat', w.player.world, at(8.5, y, 8.5));
  for (const p of [w.player, guest.player]) await p.teleport(at(8.5, POOL + 1, 9.5));
  await sleep(300);
  const seen = [];
  guest.bot._client.on('set_passengers', (p) => { if (p.entityId === two.id) seen.push(p.passengers.length); });
  await w.use(two);
  await w.use(two, { by: guest.bot });
  assert.deepEqual(two.passengers.map((p) => p.username), ['Testeur', 'Invite'], 'both aboard');
  await w.tick(2);
  await sleep(50);
  assert.ok(seen.includes(2), 'told to the guest');
  await w.drive(1, y, 1, 0, guest.bot);
  assert.ok(two.position.x > 8, 'the second does not drive');
  w.bot._client.write('steer_boat', { leftPaddle: true, rightPaddle: false });
  await sleep(20);
  assert.ok(two.paddleLeft && !two.paddleRight, 'the paddles are the driver\'s');
  await w.sneak();
  assert.deepEqual(two.passengers.map((p) => p.username), ['Invite'], 'the driver got off');
  await w.tick(2);
  await w.drive(two.position.x + 0.3, two.position.y, two.position.z, 0, guest.bot);
  await w.tick(1);
  assert.ok(two.position.x > 8.7, 'the other drives now');
  await w.player.teleport(at(8.5, POOL + 1, 9.5));
  await sleep(100);
  await w.use(two);
  assert.equal(two.passengers.length, 2);
  await w.tick(2);
  await w.serv.saveEverything();
  const wanted = two.uuid;
  await w.stop();
  w = await open(crashed);
  await sleep(500);
  const back = await w.join('Invite');
  await sleep(500);
  assert.equal(w.boats().filter((b) => b.uuid === wanted).length, 1, `the boat both were on is there once (${w.boats().map((b) => [b.vehicleKind, b.uuid])})`);
  assert.ok(back.player, 'the guest back');
  // ---- the commands reach it: /tp with who is aboard, /kill
  const left = w.boats().find((b) => b.uuid === wanted);
  for (const rider of [...left.passengers]) w.serv.vehicles.stopRiding(rider);
  await w.player.teleport(left.position.offset(0, 1, 1));
  await sleep(100);
  await w.use(left);
  assert.equal(w.player.vehicle, left, 'aboard');
  await useCommand(w.serv, w.player, 'tp @e[type=cherry_boat] 5.5 70 5.5');
  assert.deepEqual([left.position.x, left.position.y, left.position.z], [5.5, 70, 5.5], 'a boat teleported');
  await useCommand(w.serv, w.player, 'kill @e[type=cherry_boat]');
  assert.ok(left.removed && !w.player.vehicle, 'and killed, its rider off it');
  assert.deepEqual(w.warned.filter((m) => /xception|rror/.test(m)), [], 'no exception');
  await w.stop();
  process.stderr.write('extras: two players aboard, the driver leaving, the world closed on both; the commands\n');
}

/** The boat its driver's client moves, by the client's own physics (mineflayer's, with src/mineflayer/entityCollisions.ts), a
 * tick of the server after each of its: it stops at a moored one and pushes it, and a cow, its moves taken, and goes
 * through what lies on the water; /tp'ed under its driver, it stays there */
async function client() {
  globalThis.customEvents ??= { on() {} };
  const { watchEntityCollisions } = h.source('mineflayer/entityCollisions.ts');
  for (const version of ['1.21.4', '1.16.5']) {
    const w = await open(path.join(scratch, `client${version}`), { version }, POOL, { physics: true });
    const { serv, bot, player, mcData } = w;
    watchEntityCollisions(bot);
    const type = mcData.version['>=']('1.21.2') ? 'oak_boat' : 'boat';
    await useCommand(serv, player, `fill 0 ${POOL - 2} 0 45 ${POOL - 2} 20 stone`);
    await useCommand(serv, player, `fill 1 ${POOL - 1} 1 44 ${POOL - 1} 19 water`);
    await player.teleport(at(5.5, POOL + 1, 9.5));
    await sleep(300);
    bot.physics.physicsIntervalMs = 15;
    bot.on('physicsTick', () => { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); });
    const mine = serv.vehicles.spawn('oak_boat', player.world, at(5.5, POOL, 9.5), { yRot: -90 });
    const moored = serv.vehicles.spawn('oak_boat', player.world, at(12.5, POOL, 9.7));
    const cow = serv.spawnMob(mcData.entitiesByName.cow.id, player.world, at(24.5, POOL, 9.2));
    await useCommand(serv, player, `summon item 8.5 ${POOL} 9.5 {Item:{id:"minecraft:stone",${type === 'boat' ? 'Count:1b' : 'count:1'}}}`);
    await bot.waitForTicks(20);
    await w.use(mine);
    await until(`${version}: aboard`, () => bot.vehicle?.id === mine.id);
    // (what the client moves by itself, the item on the water among it, asks for no entity in its way: each would look at them all)
    let others = false, asked = 0;
    const { getVehicleCollisions } = bot.physicsWorld;
    bot.physicsWorld.getVehicleCollisions = (box) => { if (others) asked++; return getVehicleCollisions(box); };
    bot.prependListener('entityPhysicsTick', () => { others = true; });
    bot.on('entityPhysicsTick', () => { others = false; });
    let refused = 0;
    const count = () => { refused++; };
    bot._client.on('vehicle_move', count);
    bot.setControlState('forward', true);
    await until(`${version}: past both (${mine.position}, the boat ${moored.position}, the cow ${cow.position})`, () => mine.position.x > 32, 12000);
    bot.setControlState('forward', false);
    await bot.waitForTicks(60);
    assert.ok(moored.position.x > 13.5, `${version}: the moored boat pushed (${moored.position})`);
    // (a cow that swims towards it may have one refused, as in the game; with the blocks alone in its way it is each one, 130)
    assert.ok(refused <= 5, `${version}: ${refused} moves refused`);
    bot._client.off('vehicle_move', count);
    assert.ok(bot.entityPhysics.contexts.size > 0, `${version}: the client moves the item`);
    assert.equal(asked, 0, `${version}: the vehicle's colliders asked for what it does not drive`);
    for (let i = 0; i < 10; i++) {
      const x = i % 2 ? 40.5 : 5.5;
      await sleep(i * 1.5);
      await useCommand(serv, player, `tp @e[type=${type},limit=1,sort=nearest] ${x} ${POOL - 0.4} 5.5`);
      await bot.waitForTicks(6);
      assert.ok(mine.position.distanceTo(at(x, POOL - 0.4, 5.5)) < 0.3 && bot.vehicle.position.distanceTo(mine.position) < 0.3 && player.vehicle === mine, `${version}: teleported to ${x}, there on both sides (${mine.position}, ${bot.vehicle.position})`);
    }
    // (AbstractBoat.positionRider: who sits behind turns with the boat on the client of the one who drives it, not on the server)
    const pig = serv.spawnMob(mcData.entitiesByName.pig.id, player.world, mine.position.clone());
    pig.yaw = pig.yawDeg = mine.yRot + 30;
    serv.vehicles.startRiding(pig, mine);
    await until(`${version}: a pig aboard`, () => bot.vehicle.passengers.length === 2);
    await bot.waitForTicks(4);
    const told = pig.yawDeg, heading = bot.vehicle.yaw, wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const turned = () => wrap(bot.entities[pig.id].yaw - bot.vehicle.yaw), before = turned();
    // (less than what makes the server turn it: 105 degrees from its bow)
    bot.setControlState('right', true);
    await bot.waitForTicks(5);
    bot.setControlState('right', false);
    await bot.waitForTicks(30);
    assert.ok(Math.abs(wrap(bot.vehicle.yaw - heading)) > 0.4, `${version}: the boat turned (${heading}, ${bot.vehicle.yaw})`);
    assert.ok(Math.abs(wrap(turned() - before)) < 0.02 && Math.abs(before) < 0.6, `${version}: the pig turned with the boat (${before}, ${turned()})`);
    assert.equal(pig.yawDeg, told, `${version}: the server's pig left as it was`);
    assert.deepEqual(w.warned.filter((m) => /xception|rror/.test(m)), [], `${version}: no exception`);
    await w.stop();
    process.stderr.write(`client: ${version}: a boat and a cow pushed, ${refused} moves refused; teleported ten times\n`);
  }
}

/** The versions single player offers beside 1.21.4: a boat put down by hand, afloat, driven — before 1.9 by the keys —, hit,
 * saved and read again, told as the version's packets; one with a chest from 1.19; the falls that break it before 1.21.2 */
async function versions() {
  for (const version of (arg('--versions') ?? '1.21.4,1.21.6,1.21.1,1.20.4,1.19.3,1.16.5,1.12.2,1.9.4,1.8.8').split(',')) {
    const folder = path.join(scratch, `v${version}`);
    let w = await open(folder, { version, 'view-distance': 2 });
    const v = w.mcData.version, own = v['>=']('1.21.2'), old = v['<']('1.9');
    const { createSerializer, createDeserializer } = h.req('minecraft-protocol');
    const serializer = createSerializer({ state: 'play', isServer: true, version, customPackets: {} });
    const deserializer = createDeserializer({ state: 'play', isServer: false, version, customPackets: {}, noErrorLogging: true });
    const bad = [], told = new Set(), ids = new Set(), data = [];
    w.serv.on('newEntity', (e) => { if (e.type === 'object') ids.add(e.id); });
    for (const name of [...CART_PACKETS, 'attach_entity'])
      w.bot._client.on(name, (params) => {
        if (![params.entityId, params.vehicleId, ...(params.entityIds ?? [])].some((id) => ids.has(id))) return;
        told.add(name);
        try {
          const read = deserializer.parsePacketBuffer(serializer.createPacketBuffer({ name, params })).data.params;
          if (name === 'entity_metadata') data.push(...read.metadata);
        } catch (e) { bad.push(`${name} ${JSON.stringify(params)}: ${e.message}`); }
      });
    await w.pool();
    await w.player.teleport(at(8.5, POOL + 1, 8.5));
    await sleep(200);
    await w.tick();
    const wood = v['>=']('1.13') ? 'birch' : 'oak', itemName = v['<']('1.13') ? 'boat' : 'birch_boat';
    w.player.inventory.updateSlot(36, w.item(itemName));
    w.player.heldItemSlot = 0;
    w.bot._client.write('look', { yaw: 0, pitch: 60, onGround: false, flags: { onGround: false } });
    await sleep(20);
    w.bot._client.write('use_item', { hand: 0, sequence: 1, rotation: { x: 0, y: 60 } });
    await until(`${version}: a boat on the water`, () => w.boats().length === 1);
    let [b] = w.boats();
    assert.equal(b.vehicleKind, old ? 'boat' : `${wood}_boat`, version);
    await w.tick(60);
    const level = b.position.y;
    assert.ok(level > POOL - 0.7 && level < POOL + 0.1 && Math.abs(b.motion.y) < 0.03, `${version}: afloat (${level}, ${b.motion.y})`);
    await w.use(b);
    assert.equal(w.player.vehicle, b, `${version}: got on`);
    await w.tick(2);
    const { x, z } = b.position;
    if (old) {
      w.bot._client.write('look', { yaw: -90, pitch: 0, onGround: false });
      w.bot._client.write('steer_vehicle', { sideways: 0, forward: 0.98, jump: 0 });
      await sleep(20);
      await w.tick(40);
      assert.ok(b.position.x > x + 0.8 && Math.abs(b.position.z - z) < 0.2, `${version}: moved by its rider's keys (${b.position}, from ${x} ${z})`);
      w.bot._client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 0 });
      await sleep(20);
    } else {
      for (let i = 1; i <= 5; i++) { await w.drive(x + i * 0.2, level, z, -90); await w.tick(); }
      assert.ok(Math.abs(b.position.x - x - 1) < 1e-9, `${version}: driven (${b.position})`);
      w.bot._client.write('steer_boat', { leftPaddle: true, rightPaddle: true });
      await sleep(20);
      await w.tick(2);
      assert.ok(b.paddleLeft && b.paddleRight, `${version}: its paddles`);
    }
    await sleep(30);
    assert.ok(w.bot.vehicle?.id === b.id, `${version}: its client on it`);
    // ---- left aboard, opened again
    const { uuid } = b;
    await w.serv.saveEverything();
    await w.stop();
    w = await open(folder, { version, 'view-distance': 2 });
    await until(`${version}: aboard again`, () => w.player.vehicle?.uuid === uuid, 8000);
    [b] = w.boats();
    assert.equal(w.boats().length, 1, `${version}: once`);
    assert.equal(b.vehicleKind, old ? 'boat' : `${wood}_boat`, `${version}: of the same wood`);
    const nbt = w.serv.entityToNbt(b);
    assert.deepEqual([nbt.id.value, nbt.Type?.value], [v['<']('1.11') ? 'Boat' : own ? 'minecraft:birch_boat' : 'minecraft:boat', own || old ? undefined : wood], `${version}: saved as the version's`);
    await w.tick(2);
    await w.sneak();
    assert.ok(!w.player.vehicle, `${version}: got off`);
    // ---- left in the world, with a pig in it: read again with its chunk
    const pig = Object.values(w.mcData.entitiesByName).find((e) => /^pig$/i.test(e.name));
    w.serv.vehicles.startRiding(w.serv.spawnMob(pig.id, w.player.world, b.position), b);
    await w.serv.saveEverything();
    await w.stop();
    w = await open(folder, { version, 'view-distance': 2 });
    await until(`${version}: the boat back with its chunk`, () => w.boats().length === 1, 8000);
    await sleep(200);
    [b] = w.boats();
    assert.deepEqual([w.boats().length, b.uuid, b.vehicleKind, b.passengers.map((p) => p.name.toLowerCase())], [1, uuid, old ? 'boat' : `${wood}_boat`, ['pig']], `${version}: the same, its rider in it`);
    w.serv.vehicles.riding.ejectPassengers(b);
    // ---- hit: shaken, then broken, its item left
    await w.player.teleport(b.position.offset(0, 1, 1.5));
    await sleep(60);
    w.player.gameMode = 0;
    await w.use(b, { mouse: 1 });
    await w.tick(2);
    assert.ok(b.damage > 0 && !b.removed, `${version}: shaken`);
    await w.serv.hurt(b, 5, { cause: 'cactus' });
    assert.deepEqual(w.sums()[itemName] >= 1 && b.removed, true, `${version}: broken, its item left (${JSON.stringify(w.sums())})`);
    // ---- with a chest, from 1.19; its loot of the version's count
    if (v['>=']('1.19')) {
      const chest = w.serv.vehicles.spawn('mangrove_chest_boat', w.player.world, at(6.5, POOL, 6.5));
      chest.slots[4] = w.item('stick', 9);
      await w.player.teleport(at(6.5, POOL + 1, 7.5));
      await sleep(60);
      await w.use(chest, { sneaking: true });
      await until(`${version}: its window`, () => w.bot.currentWindow?.slots[4]?.count === 9);
      w.player.customWindow.close();
      w.player.crouching = false;
      const back = w.serv.entityToNbt(chest);
      assert.deepEqual([back.id.value, back.Type?.value], [own ? 'minecraft:mangrove_chest_boat' : 'minecraft:chest_boat', own ? undefined : 'mangrove'], `${version}: saved as the version's`);
      const again = w.serv.vehicles.fromNbt(w.player.world, { ...back, UUID: undefined, Pos: { type: 'list', value: { type: 'double', value: [5.5, POOL, 10.5] } } });
      assert.deepEqual([again.vehicleKind, again.slots[4]?.count], ['mangrove_chest_boat', 9], `${version}: and read`);
      chest.kill();
      again.kill();
    }
    // ---- a fall of twelve blocks on the ground (from 1.9 to 1.21.1 some heights alone break it, where a tick ends just over the ground: 12, 13, 49, 51…)
    for (const e of Object.values(w.serv.entities)) if (/^(item|pig)$/i.test(e.name)) e.destroy();
    const fallen = w.serv.vehicles.spawn(old ? 'boat' : `${wood}_boat`, w.player.world, at(2.5, POOL + 12.0005, 2.5));
    for (let i = 0; i < 60 && !fallen.onGround && !fallen.removed; i++) await w.tick();
    await w.tick(2);
    const sums = w.sums(), planks = v['<']('1.13') ? 'planks' : 'birch_planks';
    assert.deepEqual([fallen.removed, sums[planks], sums.stick], own ? [false, undefined, undefined] : [true, 3, 2], `${version}: a fall (${JSON.stringify(sums)})`);
    // ---- by /summon, its data read by a player of the version
    const id = v['<']('1.11') ? 'boat' : own ? 'cherry_boat' : 'boat';
    if (!old) {
      const n = w.boats().length;
      await useCommand(w.serv, w.player, `summon ${id} 9.5 ${POOL + 1} 9.5${own ? '' : ' {Type:"jungle"}'}`);
      assert.equal(w.boats().length, n + 1, `${version}: summoned (${w.warned})`);
      if (!own) assert.equal(w.boats().at(-1).vehicleKind, 'jungle_boat', `${version}: with its wood`);
    }
    assert.ok(told.has('spawn_entity') && (old || data.length), `${version}: told (${[...told]})`);
    assert.deepEqual(bad, [], `${version}: packets its protocol does not write`);
    assert.deepEqual(w.warned.filter((m) => /xception|rror/.test(m)), [], `${version}: no exception`);
    await w.stop();
    process.stderr.write(`versions: ${version} (${[...told].join(', ')})\n`);
  }
}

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
  // (the parts in three processes, side by side)
  if (!only) {
    const rest = ['extras', 'client', ...names.slice(-6)];
    return inProcesses(import.meta.url, [['versions'], names.slice(0, -6), rest]);
  }
  if (only.includes('extras')) await extras();
  if (only.includes('client')) await client();
  if (only.includes('versions')) await versions();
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
