#!/usr/bin/env node
// The browser's single player minecarts and rails (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/vehicles/,
// dist/lib/redstone/rails.js) against the game's own: tracks set by commands and by a player's hand, carts summoned, put on
// rails, pushed, ridden, broken — the same on both servers —, each cart's place, motion, rotation and ground, each rail's
// state read after every tick and compared with what a vanilla 1.21.4 server did (tools/minecraft/squid-minecart-traces.json,
// recorded with --vanilla). Then what a trace does not show (extras): what the players are told, a world saved and opened
// again while riding, mobs saved as passengers, what breaks a cart and what it leaves, the place its rider is told when it goes,
// a rider's fall and its respawn, a vehicle that is not played kept, the older versions.
//   node tools/minecraft/squid-minecart-check.mjs <client tree> [--squid <copy>] [--only <scenario>,…] [--print]
//   node tools/minecraft/squid-minecart-check.mjs <client tree> --vanilla [--port 26101]   records the traces: a scratch
//     vanilla 1.21.4 server (vanilla-harness.mjs) on 127.0.0.1:<port>, RCON on <port>+1; its game frozen and stepped a tick
//     at a time (/tick) — but a cart a player rides, which the game never freezes: read at 5 ticks a second
// --squid: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { loadSquid, sleep, until, within } from './squid-harness.mjs';
import { FLOOR_Y, playerActions, squidStage, vanillaServer, vanillaStage } from './vanilla-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--only', '--port', '--versions'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-minecart-traces.json');
const scratch = `/tmp/orthros-scratch/squid-minecart-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid') });
const { Vec3 } = h.req('vec3');
const snbt = h.req('flying-squid/dist/lib/snbt');

// ================================================================================================ the scenarios
// (each on the stone floor at y 10, a scenario's place cleared before the next one)
const Y = FLOOR_Y + 1;
/** a cart's height on a flat rail: 1/16 of a block */
const ON = Y + 0.0625;
/** a loop of rails with two slopes, set as a player would: blocks under the upper part, rails one by one */
const SCENARIOS = {
  /** a cart pushed along 20 rails, over a powered one, to the end of the line and off it on the stone */
  async straight(d) {
    await d.cmd(`fill 1 ${Y} 1 20 ${Y} 1 rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 1.5, '{Motion:[0.35d,0.0d,0.0d]}');
    await d.ticks(60);
    await d.cart('b', 18.5, ON, 1.5, '{Motion:[0.6d,0.0d,0.0d]}');
    await d.ticks(40);
  },
  /** rails set one after the other around two corners and back: their shapes, a cart sent along with powered rails */
  async curves(d) {
    for (let x = 2; x <= 8; x++) await d.cmd(`setblock ${x} ${Y} 4 rail`);
    for (let z = 5; z <= 9; z++) await d.cmd(`setblock 8 ${Y} ${z} rail`);
    for (let x = 7; x >= 2; x--) await d.cmd(`setblock ${x} ${Y} 9 rail`);
    for (let z = 8; z >= 5; z--) await d.cmd(`setblock 2 ${Y} ${z} rail`);
    await d.watch([[2, Y, 4], [3, Y, 4], [8, Y, 4], [8, Y, 6], [8, Y, 9], [5, Y, 9], [2, Y, 9], [2, Y, 5]]);
    await d.cmd(`setblock 5 ${Y - 1} 4 redstone_block`);
    await d.cmd(`setblock 5 ${Y} 4 powered_rail[shape=east_west]`);
    await d.cart('a', 3.5, ON, 4.5, '{Motion:[0.2d,0.0d,0.0d]}');
    await d.ticks(110);
  },
  /** up a slope of three blocks, a flat top, down on the other side: with a start from a powered rail, then rolled back */
  async slopes(d) {
    await d.cmd(`fill 6 ${Y} 13 12 ${Y} 13 stone`);
    await d.cmd(`fill 7 ${Y + 1} 13 11 ${Y + 1} 13 stone`);
    await d.cmd(`fill 8 ${Y + 2} 13 10 ${Y + 2} 13 stone`);
    for (const [x, y] of [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 1], [7, 2], [8, 3], [9, 3], [10, 3], [11, 2], [12, 1], [13, 0], [14, 0], [15, 0], [16, 0]])
      await d.cmd(`setblock ${x} ${Y + y} 13 rail`);
    await d.watch([[5, Y, 13], [6, Y + 1, 13], [7, Y + 2, 13], [8, Y + 3, 13], [10, Y + 3, 13], [11, Y + 2, 13], [12, Y + 1, 13], [13, Y, 13]]);
    await d.cart('a', 2.5, ON, 13.5, '{Motion:[1.2d,0.0d,0.0d]}');
    await d.ticks(60);
    await d.cart('b', 3.5, ON, 13.5, '{Motion:[0.3d,0.0d,0.0d]}');
    await d.ticks(50);
    await d.cart('c', 11.5, Y + 2 + 0.5625, 13.5);
    await d.ticks(50);
  },
  /** the same slopes along z, each way, by powered rails on the climb */
  async slopesZ(d) {
    await d.cmd(`fill 26 ${Y} 5 26 ${Y} 9 stone`);
    await d.cmd(`fill 26 ${Y + 1} 6 26 ${Y + 1} 8 stone`);
    for (const [z, y] of [[1, 0], [2, 0], [3, 0], [4, 0], [5, 1], [6, 2], [7, 2], [8, 2], [9, 1], [10, 0], [11, 0], [12, 0]])
      await d.cmd(`setblock 26 ${Y + y} ${z} ${z === 3 || z === 4 || z === 10 ? 'powered_rail' : 'rail'}`);
    for (const z of [3, 4, 10]) await d.cmd(`setblock 25 ${Y} ${z} redstone_torch`);
    await d.watch([3, 4, 5, 6, 8, 9, 10].map((z) => [26, [5, 9].includes(z) ? Y + 1 : [6, 8].includes(z) ? Y + 2 : Y, z]));
    await d.cart('a', 26.5, ON, 1.5, '{Motion:[0.0d,0.0d,0.1d]}');
    await d.ticks(70);
    await d.cart('b', 26.5, ON, 12.5, '{Motion:[0.0d,0.0d,-0.3d]}');
    await d.ticks(60);
  },
  /** powered rails: a launcher against a solid block switched on by a lever, the brake of those that are off, a cart
   * stopped on one that starts again */
  async powered(d) {
    await d.cmd(`setblock 0 ${Y} 17 stone`);
    await d.cmd(`fill 1 ${Y} 17 2 ${Y} 17 powered_rail[shape=east_west]`);
    await d.cmd(`fill 3 ${Y} 17 12 ${Y} 17 rail[shape=east_west]`);
    await d.cmd(`fill 13 ${Y} 17 16 ${Y} 17 powered_rail[shape=east_west]`);
    await d.cmd(`fill 17 ${Y} 17 20 ${Y} 17 rail[shape=east_west]`);
    await d.cmd(`setblock 21 ${Y} 17 stone`);
    await d.cmd(`setblock 1 ${Y} 18 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 15 ${Y} 18 lever[face=floor,facing=east]`);
    await d.watch([[1, Y, 17], [2, Y, 17], [13, Y, 17], [16, Y, 17]]);
    await d.cart('a', 1.5, ON, 17.5);
    await d.ticks(4);
    await d.use([1, Y, 18]);
    await d.ticks(60);
    await d.use([15, Y, 18]);
    await d.ticks(40);
  },
  /** a launcher facing south, its block to the north; then one to the west of its block */
  async launchers(d) {
    await d.cmd(`setblock 2 ${Y} 20 stone`);
    await d.cmd(`setblock 2 ${Y} 21 powered_rail[shape=north_south]`);
    await d.cmd(`fill 2 ${Y} 22 2 ${Y} 26 rail`);
    await d.cmd(`setblock 12 ${Y} 21 glass`);
    await d.cmd(`setblock 11 ${Y} 21 powered_rail[shape=east_west]`);
    await d.cmd(`setblock 16 ${Y} 21 stone`);
    await d.cmd(`setblock 15 ${Y} 21 powered_rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 21.5);
    await d.cart('b', 11.5, ON, 21.5);
    await d.cart('c', 15.5, ON, 21.5);
    await d.cmd(`setblock 3 ${Y} 21 redstone_block`);
    await d.cmd(`setblock 11 ${Y} 22 redstone_block`);
    await d.cmd(`setblock 15 ${Y} 22 redstone_block`);
    await d.ticks(40);
  },
  /** a detector rail with a lamp beside it and one under it, a comparator behind: on while a cart is on it, off on the
   * game's schedule; a cart left on it */
  async detector(d) {
    await d.cmd(`fill 1 ${Y} 29 14 ${Y} 29 rail[shape=east_west]`);
    await d.cmd(`setblock 6 ${Y - 1} 29 redstone_lamp`);
    await d.cmd(`setblock 6 ${Y} 29 detector_rail[shape=east_west]`);
    await d.cmd(`setblock 6 ${Y} 30 redstone_lamp`);
    await d.cmd(`setblock 6 ${Y - 1} 30 redstone_lamp`);
    await d.cmd(`setblock 6 ${Y} 28 comparator[facing=south]`);
    await d.cmd(`setblock 7 ${Y} 29 powered_rail[shape=east_west]`);
    await d.watch([[6, Y, 29], [6, Y - 1, 29], [6, Y, 30], [6, Y - 1, 30], [6, Y, 28], [7, Y, 29]]);
    await d.cart('a', 2.5, ON, 29.5, '{Motion:[0.3d,0.0d,0.0d]}');
    await d.ticks(60);
    await d.cart('b', 6.5, ON, 29.5);
    await d.ticks(45);
    await d.cmd('kill @e[type=minecart]');
    await d.ticks(25);
  },
  /** activator rails: off, nothing; on, a cart shaken each time it is over it (its data), its passenger thrown out */
  async activator(d) {
    await d.cmd(`fill 1 ${Y} 33 14 ${Y} 33 rail[shape=east_west]`);
    await d.cmd(`fill 5 ${Y} 33 6 ${Y} 33 activator_rail[shape=east_west]`);
    await d.cmd(`setblock 5 ${Y} 32 lever[face=floor,facing=east]`);
    await d.watch([[5, Y, 33], [6, Y, 33]]);
    await d.cart('a', 2.5, ON, 33.5, '{Motion:[0.3d,0.0d,0.0d],Passengers:[{id:"minecraft:pig",NoAI:1b,Tags:["p"]}]}');
    await d.track('p');
    await d.ticks(20);
    await d.use([5, Y, 32]);
    await d.cart('b', 2.5, ON, 33.5, '{Motion:[0.3d,0.0d,0.0d],Passengers:[{id:"minecraft:pig",NoAI:1b,Tags:["q"]}]}');
    await d.track('q');
    await d.ticks(40);
  },
  /** two carts meeting head on, one running into one at rest, three in a row, one crossing the way of another */
  async collisions(d) {
    await d.cmd(`fill 1 ${Y} 37 16 ${Y} 37 rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 37.5, '{Motion:[0.3d,0.0d,0.0d]}');
    await d.cart('b', 9.5, ON, 37.5, '{Motion:[-0.35d,0.0d,0.0d]}');
    await d.ticks(50);
    await d.cmd(`fill 1 ${Y} 40 20 ${Y} 40 rail[shape=east_west]`);
    await d.cart('c', 2.5, ON, 40.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.cart('e', 7.5, ON, 40.5);
    await d.cart('f', 9.0, ON, 40.5);
    await d.ticks(60);
    await d.cmd(`fill 24 ${Y} 37 24 ${Y} 44 rail[shape=north_south]`);
    await d.cart('g', 24.5, ON, 38.5, '{Motion:[0.0d,0.0d,0.3d]}');
    await d.cart('i', 25.2, Y, 42.5);
    await d.ticks(40);
  },
  /** three carts pressed together on a line across a chunk's border, the last to come over it the first there was: pushed in
   * the order they entered their 16-block section */
  async pileUp(d) {
    for (const [x, a, b, c] of [[2, 50.21, 46.27, 47.32], [10, 50.14, 46, 47.13]]) {
      await d.cmd(`fill ${x} ${Y} 40 ${x} ${Y} 56 rail[shape=north_south]`);
      await d.cart(`a${x}`, x + 0.5, ON, a, '{Motion:[0.0d,0.0d,-0.3d]}');
      await d.cart(`b${x}`, x + 0.5, ON, b);
      await d.cart(`c${x}`, x + 0.5, ON, c);
    }
    await d.ticks(40);
  },
  /** carts whose rider meets another cart: a mob pushes from the place it had before its cart's move (two carts running
   * after each other around a small loop: near enough in its corners); a cart on a cart has its own tick */
  async riderPushes(d) {
    const riding = (motion, type, tag, more = '') => `{Motion:[${motion}d,0.0d,0.0d],Passengers:[{id:"minecraft:${type}",Tags:["${tag}"]${more}}]}`;
    for (const [x, a, b] of [[2, '0.4', '0.42'], [10, '0.36', '0.38']]) {
      for (let i = 0; i <= 3; i++) await d.cmd(`setblock ${x + i} ${Y} 66 rail`);
      for (let i = 1; i <= 3; i++) await d.cmd(`setblock ${x + 3} ${Y} ${66 + i} rail`);
      for (let i = 2; i >= 0; i--) await d.cmd(`setblock ${x + i} ${Y} 69 rail`);
      for (let i = 2; i >= 1; i--) await d.cmd(`setblock ${x} ${Y} ${66 + i} rail`);
      await d.cart(`a${x}`, x + 0.5, ON, 66.5, riding(a, 'chicken', `r${x}`, ',NoAI:1b'));
      await d.track(`r${x}`);
      await d.cart(`b${x}`, x + 2.5, ON, 69.5, riding(b, 'pig', `s${x}`, ',NoAI:1b'));
      await d.track(`s${x}`);
    }
    await d.ticks(60);
    await d.cmd(`fill 1 ${Y} 74 22 ${Y} 74 rail[shape=east_west]`);
    await d.cart('f', 2.5, ON, 74.5, riding('0.4', 'minecart', 't'));
    await d.track('t');
    await d.cart('g', 7.5, ON, 74.5);
    await d.ticks(40);
  },
  /** a mob in the way of a fast cart picked up, one beside a slow cart pushing it; the seats of a pig, a zombie, a villager
   * (monsters: not in Peaceful, at night) */
  async mobs(d) {
    await d.cmd('difficulty easy');
    await d.cmd('time set 18000');
    await d.cmd(`fill 1 ${Y} 47 18 ${Y} 47 rail[shape=east_west]`);
    await d.mob('p', 'pig', 8.5, Y, 47.5);
    await d.cart('a', 2.5, ON, 47.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.ticks(60);
    for (const [i, type] of ['pig', 'zombie', 'villager', 'skeleton', 'chicken'].entries()) {
      await d.cart(`v${i}`, 2.5 + i * 3, Y, 51.5, `{Passengers:[{id:"minecraft:${type}",NoAI:1b,Tags:["r${i}"]}]}`);
      await d.track(`r${i}`);
    }
    await d.ticks(8);
    await d.cart('b', 24.5, Y, 47.5);
    await d.mob('z', 'zombie', 25.1, Y, 47.8);
    await d.ticks(30);
    await d.cmd('time set 6000');
    await d.cmd('difficulty peaceful');
  },
  /** off the rails: falling, sliding on stone, on soul sand, bouncing on slime, into a wall; in a cobweb */
  async offRails(d) {
    await d.cart('a', 3.5, Y + 6, 55.5, '{Motion:[0.3d,0.0d,0.1d]}');
    await d.cmd(`fill 10 ${Y - 1} 54 16 ${Y - 1} 56 soul_sand`);
    await d.cart('b', 11.5, Y + 1, 55.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.cmd(`fill 20 ${Y - 1} 54 22 ${Y - 1} 56 slime_block`);
    await d.cart('c', 21.5, Y + 5, 55.5);
    await d.cmd(`fill 5 ${Y} 60 5 ${Y + 1} 62 stone`);
    await d.cart('e', 3.5, Y + 0.5, 61.5, '{Motion:[0.4d,0.0d,0.05d]}');
    await d.cmd(`setblock 27 ${Y + 1} 55 cobweb`);
    await d.cart('f', 27.5, Y + 4, 55.5);
    await d.ticks(60);
  },
  /** coming down with some speed: along slime (thrown back, then slowed by it), and past the edge of a slime block, a bed or a
   * stone on the tick it lands there (each at six places a step apart: one of them does) */
  async landings(d) {
    await d.cmd(`fill 2 ${Y - 1} 2 12 ${Y - 1} 4 slime_block`);
    await d.cart('a', 3.5, Y + 1, 3.5, '{Motion:[0.35d,0.0d,0.02d]}');
    await d.cart('b', 10.5, Y, 3.5, '{Motion:[-0.3d,0.0d,0.0d]}');
    for (const [row, block] of ['slime_block', 'red_bed', 'stone'].entries()) {
      for (let i = 0; i < 6; i++) {
        const x = 2 + i * 5, z = 10 + row * 4;
        await d.cmd(`setblock ${x} ${Y + 1} ${z} ${block}`);
        await d.cart(`${row}${i}`, x - 1.4 + i * 0.07, Y + 3.2, z + 0.5, '{Motion:[0.4d,0.0d,0.0d]}');
      }
    }
    await d.ticks(40);
    await d.cmd('kill @e[type=item]');
  },
  /** riders wider than a block thrown out by an activator rail between two walls: into the block beside it all the same */
  async wideRiders(d) {
    for (const [i, type] of ['horse', 'iron_golem', 'polar_bear', 'sniffer'].entries()) {
      const x = 2 + i * 7, z = 30;
      await d.cmd(`fill ${x - 1} ${Y} ${z - 2} ${x + 5} ${Y + 2} ${z - 2} glass`);
      await d.cmd(`fill ${x - 1} ${Y} ${z + 2} ${x + 5} ${Y + 2} ${z + 2} glass`);
      await d.cmd(`fill ${x} ${Y} ${z} ${x + 4} ${Y} ${z} rail[shape=east_west]`);
      await d.cmd(`setblock ${x + 2} ${Y - 1} ${z} redstone_block`);
      await d.cmd(`setblock ${x + 2} ${Y} ${z} activator_rail[shape=east_west]`);
      await d.cart(`c${i}`, x + 0.5, ON, z + 0.5, `{Motion:[0.3d,0.0d,0.0d],Passengers:[{id:"minecraft:${type}",Health:10.0f,NoAI:1b,Tags:["r${i}"]}]}`);
      await d.track(`r${i}`);
    }
    await d.ticks(20);
  },
  /** riders falling with their cart: hurt past 3 blocks, less on hay, not on slime nor into water; then by their type (its
   * safe distance, its share, those no fall hurts) */
  async riderFalls(d) {
    await d.cmd(`setblock 6 ${Y} 60 hay_block`);
    await d.cmd(`setblock 10 ${Y} 60 slime_block`);
    await d.cmd(`fill 13 ${Y} 59 15 ${Y} 61 glass`);
    await d.cmd(`setblock 14 ${Y} 60 water`);
    const falls = [[2.5, 12, 'cow', 10], [6.5, 13, 'cow', 10], [10.5, 9, 'cow', 10], [14.5, 14, 'cow', 10], [18.5, 5, 'cow', 10],
      [2.5, 9, 'chicken', 4], [6.5, 9, 'cat', 4], [10.5, 16, 'goat', 8], [14.5, 9, 'horse', 8], [18.5, 11, 'frog', 8], [22.5, 7, 'fox', 8], [26.5, 5, 'villager', 8]];
    for (const [i, [x, up, type, health]] of falls.entries()) {
      await d.cart(`c${i}`, x, Y + up, i < 5 ? 60.5 : 64.5, `{Passengers:[{id:"minecraft:${type}",Health:${health}.0f,NoAI:1b,Tags:["r${i}"]}]}`);
      await d.track(`r${i}`);
    }
    await d.ticks(50);
  },
  /** into water, along a rail under it */
  async water(d) {
    await d.cmd(`fill 1 ${Y} 65 14 ${Y + 1} 69 glass`);
    await d.cmd(`fill 2 ${Y} 66 13 ${Y + 1} 68 water`);
    await d.cart('a', 4.5, Y + 3, 67.5, '{Motion:[0.2d,0.0d,0.0d]}');
    await d.cmd(`fill 17 ${Y} 65 28 ${Y + 1} 69 glass`);
    await d.cmd(`fill 18 ${Y} 66 27 ${Y} 68 water`);
    await d.cmd(`fill 18 ${Y} 67 27 ${Y} 67 rail[shape=east_west,waterlogged=true]`);
    await d.cart('b', 19.5, ON, 67.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.ticks(70);
  },
  /** pistons: a cart pushed along its rail and across it, lifted with the block under it, launched by slime */
  async pistons(d) {
    await d.cmd(`setblock 1 ${Y} 73 piston[facing=east]`);
    await d.cmd(`fill 2 ${Y} 73 8 ${Y} 73 rail[shape=east_west]`);
    await d.cmd(`setblock 12 ${Y} 73 piston[facing=east]`);
    await d.cmd(`setblock 13 ${Y} 72 rail[shape=north_south]`);
    await d.cmd(`setblock 13 ${Y} 73 rail[shape=north_south]`);
    await d.cmd(`setblock 18 ${Y} 73 piston[facing=up]`);
    await d.cmd(`setblock 18 ${Y + 1} 73 stone`);
    await d.cmd(`setblock 23 ${Y} 73 sticky_piston[facing=up]`);
    await d.cmd(`setblock 23 ${Y + 1} 73 slime_block`);
    await d.cart('a', 2.5, ON, 73.5);
    await d.cart('b', 13.5, ON, 73.3);
    await d.cart('c', 18.5, Y + 2, 73.5);
    await d.cart('e', 23.5, Y + 2, 73.5);
    await d.ticks(3);
    for (const x of [1, 12, 18, 23]) await d.cmd(`setblock ${x} ${Y} 74 redstone_block`);
    await d.ticks(20);
    for (const x of [1, 12, 18, 23]) await d.cmd(`setblock ${x} ${Y} 74 air`);
    await d.ticks(20);
  },
  /** a junction of three rails turned by a lever while carts come: one each way */
  async junction(d) {
    await d.cmd(`fill 1 ${Y} 73 5 ${Y} 73 rail[shape=east_west]`);
    await d.cmd(`fill 6 ${Y} 74 6 ${Y} 78 rail[shape=north_south]`);
    await d.cmd(`fill 6 ${Y} 72 6 ${Y} 70 rail[shape=north_south]`);
    await d.cmd(`setblock 6 ${Y} 73 rail`);
    await d.cmd(`setblock 7 ${Y} 73 lever[face=floor,facing=east]`);
    await d.watch([[6, Y, 73], [5, Y, 73], [6, Y, 72], [6, Y, 74]]);
    await d.cart('a', 1.5, ON, 73.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.ticks(30);
    await d.use([7, Y, 73]);
    await d.cart('b', 1.5, ON, 73.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.ticks(30);
    await d.use([7, Y, 73]);
    await d.ticks(2);
  },
  /** rails put by hand in every arrangement of neighbours: the sixteen sets of rails beside, each with a rail, a powered
   * rail and a detector rail in the middle; then with those beside a block higher or lower */
  async shapes(d) {
    const beside = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const watched = [];
    for (const [k, kind] of ['rail', 'powered_rail'].entries()) {
      for (let set = 0; set < 16; set++) {
        const x = 2 + (set % 8) * 4, z = 82 + (k * 2 + (set >> 3)) * 4;
        beside.forEach(([dx, dz], i) => { if (set & (1 << i)) watched.push([x + dx, Y, z + dz]); });
        watched.push([x, Y, z]);
      }
    }
    await d.watch(watched);
    for (const [k, kind] of ['rail', 'powered_rail'].entries()) {
      for (let set = 0; set < 16; set++) {
        const x = 2 + (set % 8) * 4, z = 82 + (k * 2 + (set >> 3)) * 4;
        for (const [i, [dx, dz]] of beside.entries()) if (set & (1 << i)) await d.cmd(`setblock ${x + dx} ${Y} ${z + dz} ${i === 1 ? 'detector_rail' : 'rail'}`);
        await d.place(kind, [x, Y - 1, z], { yaw: set & 1 ? 90 : 0, pitch: 60 });
      }
    }
    await d.sample('placed');
  },
  async shapesHeights(d) {
    // (each way a block higher, a block lower; a straight line broken in its middle, the block under a rail and the one a
    // slope climbs taken away)
    const watched = [];
    const all = [];
    for (const [i, [dx, dz]] of [[0, -1], [1, 0], [0, 1], [-1, 0]].entries()) {
      for (const up of [1, -1]) {
        const x = 3 + i * 7, z = up > 0 ? 100 : 106;
        all.push([x, z, dx, dz, up]);
        watched.push([x, Y + 1, z], [x + dx, Y + 1 + up, z + dz], [x - dx, Y + 1, z - dz]);
      }
    }
    await d.watch(watched);
    for (const [x, z, dx, dz, up] of all) {
      await d.cmd(`setblock ${x} ${Y} ${z} stone`);
      await d.cmd(`setblock ${x - dx} ${Y} ${z - dz} stone`);
      if (up > 0) await d.cmd(`setblock ${x + dx} ${Y + 1} ${z + dz} stone`);
      await d.cmd(`setblock ${x + dx} ${Y + 1 + up} ${z + dz} rail`);
      await d.cmd(`setblock ${x - dx} ${Y + 1} ${z - dz} rail`);
      await d.place('rail', [x, Y, z], { yaw: 30, pitch: 70 });
    }
    await d.sample('placed');
    for (const [x, z, dx, dz, up] of all) await d.cmd(up > 0 ? `setblock ${x + dx} ${Y + 1} ${z + dz} air` : `setblock ${x} ${Y} ${z} air`);
    await d.sample('support taken');
    await d.cmd('kill @e[type=item]');
  },
  /** carts put on rails by hand: flat, sloped, curved; not on stone; by dispensers — on a rail in front, on one a block
   * under, on a slope, with none (thrown out) */
  async placing(d) {
    await d.cmd(`fill 2 ${Y} 112 4 ${Y} 112 rail[shape=east_west]`);
    await d.cmd(`setblock 9 ${Y} 112 stone`);
    await d.cmd(`setblock 9 ${Y + 1} 112 rail`);
    await d.cmd(`setblock 8 ${Y} 112 rail`);
    await d.place('minecart', [3, Y, 112], { yaw: 0, pitch: 60, face: 1, cursor: [0.5, 0.0625, 0.5] });
    await d.trackNew('a', 'minecart', [3.5, Y, 112.5]);
    await d.place('minecart', [8, Y, 112], { yaw: 0, pitch: 60, face: 1, cursor: [0.5, 0.3, 0.5] });
    await d.trackNew('b', 'minecart', [8.5, Y + 0.5, 112.5]);
    await d.place('minecart', [12, Y - 1, 112], { yaw: 0, pitch: 60 });
    // (the dispensers: facing east, onto a rail, onto one a block under, onto a slope; facing down, onto one two under)
    await d.cmd(`setblock 2 ${Y} 116 dispenser[facing=east]`);
    await d.cmd(`setblock 3 ${Y} 116 rail[shape=east_west]`);
    await d.cmd(`setblock 7 ${Y + 1} 116 dispenser[facing=east]`);
    await d.cmd(`setblock 8 ${Y} 116 rail[shape=east_west]`);
    await d.cmd(`setblock 14 ${Y} 116 stone`);
    await d.cmd(`setblock 14 ${Y + 1} 116 rail`);
    await d.cmd(`setblock 13 ${Y} 116 rail`);
    await d.cmd(`setblock 12 ${Y} 116 dispenser[facing=east]`);
    for (const x of [2, 7, 12]) await d.fill([x, x === 7 ? Y + 1 : Y, 116], 'minecart');
    await d.watch([[8, Y, 112], [13, Y, 116]]);
    for (const x of [2, 7, 12]) await d.cmd(`setblock ${x} ${x === 7 ? Y + 1 : Y} 117 redstone_block`);
    await d.ticks(5);
    await d.trackNew('c', 'minecart', [3.6, Y, 116.5]);
    await d.trackNew('e', 'minecart', [8.6, Y, 116.5]);
    await d.trackNew('f', 'minecart', [13.6, Y + 0.6, 116.5]);
    await d.ticks(20);
  },
  /** hits by hand: the cart's damage and shake, back down; what a cactus and a fire do */
  async breaking(d) {
    await d.cmd('gamemode survival Testeur');
    await d.cart('a', 4.5, Y, 120.5);
    await d.ticks(2);
    await d.attack('a');
    await d.ticks(4);
    await d.attack('a');
    await d.attack('a');
    await d.ticks(14);
    await d.cmd('gamemode creative Testeur');
    await d.cmd(`setblock 12 ${Y - 2} 121 stone`);
    await d.cmd(`setblock 12 ${Y - 1} 121 sand`);
    await d.cmd(`setblock 12 ${Y} 121 cactus`);
    await d.cart('b', 12.5, Y + 2, 120.8);
    await d.cart('c', 13.2, Y, 121.3, '{Motion:[-0.3d,0.0d,0.0d]}');
    await d.cmd(`setblock 20 ${Y - 1} 121 netherrack`);
    await d.cmd(`setblock 20 ${Y} 121 fire`);
    await d.cart('e', 20.5, Y, 121.5);
    await d.ticks(12);
    await d.cmd('kill @e[type=item]');
  },
  /** hits that push: a sprinting player's (once: it stops the sprint), those of an item with Knockback, each the way the
   * player looks, away from it — on stone, on a rail */
  async hits(d) {
    await d.cmd('gamemode survival Testeur');
    await d.cmd(`fill 8 ${Y} 40 20 ${Y} 40 rail[shape=east_west]`);
    await d.cart('a', 4.5, Y, 40.5);
    await d.cart('b', 10.5, ON, 40.5);
    await d.cart('c', 26.5, Y, 40.5);
    await d.ticks(12);
    await d.attack('a', { look: [0, 20], sprint: true });
    await d.ticks(12);
    await d.attack('a', { look: [0, 20] });
    await d.ticks(12);
    await d.attack('b', { look: [-50, 20], sprint: true });
    await d.ticks(12);
    await d.hold('stick', 2);
    await d.ticks(12);
    await d.attack('c', { look: [50, 0] });
    await d.ticks(20);
    await d.hold('air');
    await d.cmd('gamemode creative Testeur');
  },
  /** ridden: got on, launched, up and down a slope, around a corner, the rider's keys on a cart at rest, sneaking off —
   * where the player ends */
  async ridden(d) {
    await d.cmd(`fill 1 ${Y} 125 4 ${Y} 125 rail[shape=east_west]`);
    await d.cmd(`setblock 5 ${Y} 125 powered_rail[shape=east_west]`);
    await d.cmd(`fill 6 ${Y} 125 8 ${Y} 125 rail[shape=east_west]`);
    await d.cmd(`setblock 9 ${Y} 125 stone`);
    for (const [x, y, z] of [[9, 1, 125], [10, 0, 125], [11, 0, 125], [12, 0, 125], [12, 0, 124], [12, 0, 123], [12, 0, 122]]) await d.cmd(`setblock ${x} ${Y + y} ${z} rail`);
    await d.watch([[8, Y, 125], [9, Y + 1, 125], [10, Y, 125], [12, Y, 125]]);
    await d.cart('a', 4.5, ON, 125.5);
    await d.live();
    await d.mount('a');
    await d.trackPlayer();
    await d.ticks(4);
    await d.keys({ forward: true }, { yaw: -90, pitch: 0 });
    await d.ticks(20);
    await d.keys({});
    await d.cmd(`setblock 5 ${Y - 1} 125 redstone_block`);
    await d.ticks(60);
    await d.sneak();
    await d.ticks(4);
    await d.frozen();
  },
  /** what a player nearby is told of a cart on its way: each tick's packets (its spawn, its moves every third tick, its
   * rotation, its motion, its data when it is hit) */
  async network(d) {
    await d.cmd(`fill 24 ${Y} 90 24 ${Y} 96 rail[shape=north_south]`);
    for (let x = 23; x >= 20; x--) await d.cmd(`setblock ${x} ${Y} 97 rail`);
    await d.cmd(`setblock 24 ${Y} 97 rail`);
    await d.cmd('gamemode survival Testeur');
    await d.stand([22.5, Y, 93.5]);
    await d.live();
    await d.packets();
    await d.cart('a', 24.5, ON, 91.5, '{Motion:[0.0d,0.0d,0.35d]}');
    await d.ticks(24);
    await d.attack('a', { stay: true });
    await d.ticks(16);
    await d.mount('a', { stay: true });
    await d.ticks(8);
    await d.sneak();
    await d.ticks(5);
    await d.cmd('kill @e[type=minecart]');
    await d.ticks(2);
    await d.frozen();
    await d.cmd('gamemode creative Testeur');
  }
};

// ================================================================================================ the two servers
/** the packets a player gets of the carts, as text (`name {…}`), the entity ids and the UUIDs left out, the two forms of a
 * motion (the packet's, the in-memory client's) one */
const CART_PACKETS = ['spawn_entity', 'rel_entity_move', 'entity_move_look', 'entity_look', 'sync_entity_position', 'entity_velocity', 'set_passengers', 'entity_metadata', 'entity_destroy'];
const packetRecorder = (bot, isCart) => {
  let got = [];
  for (const name of CART_PACKETS) {
    bot._client.on(name, (p) => {
      if (!isCart(p)) return;
      if (p.passengers) p = { passengers: p.passengers.length };
      const { entityId, entityIds, objectUUID, entityUUID, playerUUID, uuid, velocityX, velocityY, velocityZ, ...rest } = p;
      // (the metadata's order is not the game's: by index)
      if (rest.metadata) rest.metadata = [...rest.metadata].sort((a, b) => a.key - b.key).map(({ key, type, value }) => [key, type, value]);
      got.push(`${name} ${JSON.stringify(rest, Object.keys(rest).length ? undefined : null)}`);
    });
  }
  return () => { const out = got; got = []; return out; };
};
const startSprinting = (bot, entityId) => bot._client.write('entity_action', { entityId, actionId: 'start_sprinting', jumpBoost: 0 });
const ENTITY_KEYS = ['Pos', 'Motion', 'Rotation'];
/** an entity's NBT (typed) as a trace has it: a cart's place, motion, rotation, whether it is on the ground, its riders; a
 * mob's place and health (its own physics is Space Squid's) */
const entitySample = (nbt) => {
  if (!nbt) return null;
  const numbers = (k) => (nbt[k]?.value?.value ?? []).map(Number);
  return nbt.FlippedRotation
    ? [...ENTITY_KEYS.flatMap(numbers), Number(nbt.OnGround?.value ?? 0), nbt.Passengers?.value?.value?.length ?? 0] : [...numbers('Pos'), Number(nbt.Health?.value ?? 0)];
};

/** a scenario's entity gone at its first tick is not the scenario's: a monster in a Peaceful world is taken away, and what it
 * was there to show compares nothing with nothing */
const stillThere = (name) => {
  let checked = 0;
  return (tracked, { e }) => {
    for (; checked < tracked.length; checked++) assert.ok(e[checked], `${name}: ${tracked[checked].tag ?? 'the player'} is gone after its first tick`);
  };
};

async function squidDriver(name) {
  const stage = await squidStage(h, path.join(scratch, name));
  const { serv, bot, player, errors, cmd, actions, tick, state, stop } = stage;
  assert.ok(serv.vehicles, 'Space Squid has vehicles (serv.vehicles)');
  let watched = [];
  const tracked = [], trace = [], there = stillThere(name);
  let packets;
  const tagged = (tag) => Object.values(serv.entities).find((e) => (e.savedNbt?.Tags?.value?.value ?? []).includes(tag));
  const nbtOf = (e) => (e.type === 'player'
    ? { Pos: { value: { value: [e.position.x, e.position.y, e.position.z] } } } : serv.entityToNbt(e));
  /** (every cart there was) */
  const carts = new Set();
  serv.on('newEntity', (e) => { if (e.entityType === serv.entityTypeId(['minecart'], 'object') || e.entityType === serv.mcData.entitiesByName.minecart.id) carts.add(e.id); });
  const d = {
    async sample(label) { trace.push({ t: label, s: watched.map(state), e: tracked.map(({ e }) => (e.removed || !serv.entities[e.id] ? null : entitySample(nbtOf(e)))), ...(packets ? { p: packets() } : {}) }); },
    cmd: async (c) => { const r = await cmd(c); if (r?.error && !/^commands\.|No entity/.test(r.error)) errors.push(`${c}: ${r.error}`); await sleep(0); },
    async watch(list) { watched = list; await d.sample('start'); },
    async ticks(n) { for (let i = 0; i < n; i++) { await tick(); if (packets) await sleep(10); await d.sample(trace.length); there(tracked, trace.at(-1)); } },
    async track(tag) { const e = tagged(tag); assert.ok(e, `${name}: ${tag} is there`); tracked.push({ tag, e }); await d.sample(`track ${tag}`); },
    async cart(tag, x, y, z, nbt = '{}') { await d.cmd(`summon minecart ${x.toFixed(4)} ${y} ${z.toFixed(4)} {Tags:["${tag}"]${nbt.length > 2 ? `,${nbt.slice(1)}` : '}'}`); await d.track(tag); },
    async mob(tag, type, x, y, z) { await d.cmd(`summon ${type} ${x} ${y.toFixed(1)} ${z} {NoAI:1b,Tags:["${tag}"]}`); await d.track(tag); },
    async trackNew(tag, type, at) {
      const e = Object.values(serv.entities).filter((o) => o.name === type && !tracked.some((t) => t.e === o)).sort((a, b) => a.position.distanceTo(new Vec3(...at)) - b.position.distanceTo(new Vec3(...at)))[0];
      assert.ok(e, `${name}: a ${type} near ${at}`);
      tracked.push({ tag, e });
      await d.sample(`track ${tag}`);
    },
    async trackPlayer() { tracked.push({ tag: 'player', e: player }); await d.sample('player'); },
    async use(p, options = {}) {
      await player.teleport(new Vec3(p[0] + 0.5, p[1] + 1, p[2] - 1.5));
      await sleep(10);
      await actions.use(p, options);
      await d.sample(`use ${p}`);
    },
    async place(item, against, options = {}) {
      player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1));
      player.heldItemSlot = 0;
      await player.teleport(new Vec3(against[0] + 0.5, against[1] + 1.5, against[2] - 2.5));
      await sleep(10);
      await actions.use(against, options);
    },
    async fill(p, item) {
      const pos = new Vec3(...p);
      const be = await serv.containers.entityAt(player.world, pos, stage.S.name(stage.L.getBlockState(pos)));
      serv.containers.writeSlots(be, [new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1)]);
    },
    async mount(tag, { stay } = {}) {
      const { e } = tracked.find((t) => t.tag === tag);
      if (!stay) await player.teleport(new Vec3(e.position.x, e.position.y, e.position.z + 1.5));
      await sleep(20);
      bot._client.write('use_entity', { target: e.id, mouse: 0, hand: 0, sneaking: false });
      await sleep(20);
      assert.equal(player.vehicle, e, `${name}: the player got on (it is ${player.vehicle?.name}, at ${player.position})`);
      await d.sample('mount');
    },
    async attack(tag, { stay, look, sprint } = {}) {
      const { e } = tracked.find((t) => t.tag === tag);
      if (!stay) await player.teleport(new Vec3(e.position.x, e.position.y, e.position.z - 1.5));
      await sleep(10);
      if (look) actions.look(...look);
      if (sprint) startSprinting(bot, player.id);
      bot._client.write('use_entity', { target: e.id, mouse: 1, sneaking: false });
      await sleep(20);
      await d.sample(`attack ${tag}`);
    },
    async hold(name, knockback) {
      const item = name === 'air' ? null : new serv.PrismarineItem(serv.mcData.itemsByName[name].id, 1);
      if (knockback) item.enchants = [{ name: 'knockback', lvl: knockback }];
      player.inventory.updateSlot(36, item);
      player.heldItemSlot = 0;
    },
    async keys(inputs, look) {
      if (look) actions.look(look.yaw, look.pitch);
      bot._client.write('player_input', { inputs });
      await sleep(20);
    },
    async sneak() { bot._client.write('entity_action', { entityId: player.id, actionId: 'start_sneaking', jumpBoost: 0 }); await sleep(20); },
    async stand(p) { await player.teleport(new Vec3(...p)); await sleep(20); },
    async packets() { packets = packetRecorder(bot, (p) => [p.entityId, ...(p.entityIds ?? [])].some((id) => carts.has(id))); },
    live: () => d.sample('live'), frozen: async () => {}
  };
  return { ...stage, d, trace: () => trace, stop: async () => { await sleep(50); await stop(); } };
}

async function vanillaDriver(server, name, registry) {
  const stage = await vanillaStage(h, server, registry);
  const { run, bot, actions, gameTime, step, readState, stop } = stage;
  let watched = [], live = false, now = 0, packets;
  const carts = new Set();
  bot._client.on('spawn_entity', (p) => { if (p.type === registry.entitiesByName.minecart.id) carts.add(p.entityId); });
  const tracked = [], trace = [], there = stillThere(name);
  const nbtOf = async (selector) => {
    const out = await run(`data get entity ${selector}`);
    const at = out.indexOf('{');
    return at < 0 ? undefined : snbt.parse(out.slice(at)).value;
  };
  /** the cart the bot's client has at a place, once it has it (a look sent first, as a client's after a teleport: the
   * server sends the chunks and entities around a player when it moves) */
  const cartSeen = async (x, y, z) => {
    await sleep(100);
    actions.look(0, 0);
    const find = () => Object.values(bot.entities).find((e) => e.name === 'minecart' && e.position.distanceTo(new Vec3(x, y, z)) < 0.5);
    await until(`the cart at ${x} ${y} ${z} seen`, find, 20000);
    return find();
  };
  const sampleNow = async (label) => {
    const s = [], e = [];
    for (const t of tracked) {
      if (t.player) { const nbt = await nbtOf('Testeur'); e.push(nbt.Pos.value.value.map(Number)); } else e.push(entitySample(await nbtOf(t.selector)));
    }
    for (const p of watched) s.push(await readState(p));
    return { t: label, s, e };
  };
  const d = {
    /** (while the game runs: all of it read within one tick) */
    async sample(label) {
      for (let tries = 0; ; tries++) {
        const before = await gameTime(), sample = await sampleNow(label);
        if (!live || (await gameTime()) === before) {
          now = before;
          // (the tick's packets arrive with it)
          if (packets) { await sleep(20); sample.p = packets(); }
          trace.push(sample);
          return;
        }
        if (tries > 20) throw new Error(`${name}: ${label} takes more than a tick to read`);
      }
    },
    cmd: async (c) => { const r = await run(c); if (/Unknown|Incorrect|Expected|Invalid|Unable/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
    async watch(list) { watched = list; await d.sample('start'); },
    async ticks(n) {
      for (let i = 0; i < n; i++) {
        if (live) {
          const next = now + 1;
          await until('the next tick', async () => (await gameTime()) >= next, 5000);
        } else await step();
        const last = now;
        await d.sample(trace.length);
        there(tracked, trace.at(-1));
        if (live) assert.equal(now, last + 1, 'every tick read');
      }
    },
    async track(tag) { tracked.push({ tag, selector: `@e[tag=${tag},limit=1]` }); await d.sample(`track ${tag}`); },
    async cart(tag, x, y, z, nbt = '{}') { await d.cmd(`summon minecart ${x.toFixed(4)} ${y} ${z.toFixed(4)} {Tags:["${tag}"]${nbt.length > 2 ? `,${nbt.slice(1)}` : '}'}`); await d.track(tag); },
    async mob(tag, type, x, y, z) { await d.cmd(`summon ${type} ${x} ${y.toFixed(1)} ${z} {NoAI:1b,Tags:["${tag}"]}`); await d.track(tag); },
    async trackNew(tag, type, at) { await d.cmd(`tag @e[type=${type},x=${at[0]},y=${at[1]},z=${at[2]},limit=1,sort=nearest] add ${tag}`); await d.track(tag); },
    async trackPlayer() { tracked.push({ player: true }); await d.sample('player'); },
    async use(p, options = {}) {
      await run(`tp Testeur ${p[0] + 0.5} ${p[1] + 1} ${p[2] - 1.5}`);
      await sleep(100);
      await actions.use(p, options);
      await d.sample(`use ${p}`);
    },
    async place(item, against, options = {}) {
      await run(`item replace entity Testeur hotbar.0 with ${item}`);
      await run(`tp Testeur ${against[0] + 0.5} ${against[1] + 1.5} ${against[2] - 2.5}`);
      await sleep(100);
      await actions.use(against, options);
    },
    async fill(p, item) { await d.cmd(`item replace block ${p.join(' ')} container.0 with ${item}`); },
    /** (`stay`: near it already, within the tick) */
    async mount(tag, { stay } = {}) {
      const { selector } = tracked.find((t) => t.tag === tag);
      let target = { id: [...carts].at(-1) };
      if (!stay) {
        const { Pos } = await nbtOf(selector);
        const [x, y, z] = Pos.value.value;
        await run(`tp Testeur ${x} ${y} ${z + 1.5}`);
        target = await cartSeen(x, y, z);
        // (sent just after a tick: got on, then read, before the next one)
        const before = await gameTime();
        await until('a new tick', async () => (await gameTime()) > before);
      }
      bot._client.write('use_entity', { target: target.id, mouse: 0, hand: 0, sneaking: false });
      await until('the player got on', async () => (await nbtOf(selector)).Pos && /has the following/.test(await run('data get entity Testeur RootVehicle.Entity.id')), 3000);
      await d.sample('mount');
    },
    async attack(tag, { stay, look, sprint } = {}) {
      const { selector } = tracked.find((t) => t.tag === tag);
      const { Pos } = await nbtOf(selector);
      const [x, y, z] = Pos.value.value;
      if (!stay) await run(`tp Testeur ${x} ${y} ${z - 1.5}`);
      const target = stay ? { id: [...carts].at(-1) } : await cartSeen(x, y, z);
      if (look) actions.look(...look);
      if (sprint) startSprinting(bot, bot.entity.id);
      bot._client.write('use_entity', { target: target.id, mouse: 1, sneaking: false });
      await sleep(stay ? 20 : 150);
      await d.sample(`attack ${tag}`);
    },
    async hold(name, knockback) { await d.cmd(`item replace entity Testeur hotbar.0 with ${name}${knockback ? `[enchantments={levels:{"minecraft:knockback":${knockback}}}]` : ''}`); },
    async keys(inputs, look) {
      const before = await gameTime();
      if (look) actions.look(look.yaw, look.pitch);
      bot._client.write('player_input', { inputs });
      await run('time query gametime');
      assert.equal(await gameTime(), before, 'the keys within the tick');
    },
    async sneak() { bot._client.write('entity_action', { entityId: bot.entity.id, actionId: 'start_sneaking', jumpBoost: 0 }); await run('time query gametime'); },
    async stand(p) { await run(`tp Testeur ${p.join(' ')}`); await sleep(200); actions.look(0, 0); await sleep(1500); },
    async packets() { packets = packetRecorder(bot, (p) => [p.entityId, ...(p.entityIds ?? [])].some((id) => carts.has(id))); },
    /** the game running, five ticks a second (a cart a player rides is never frozen) */
    async live() { live = true; await run('tick rate 5'); await run('tick unfreeze'); await sleep(500); await d.sample('live'); },
    async frozen() { live = false; await run('tick freeze'); await run('tick rate 20'); }
  };
  return { d, trace: () => trace, stop };
}

// ------------------------------------------------------------------------------------------------ the traces' file
/** kept small: each sample only what changed since the one before — [label, [[block, state]…], [[entity, its numbers | null]…]] */
const packTrace = (trace) => {
  const palette = [], index = new Map();
  const named = (s) => { if (!index.has(s)) { index.set(s, palette.length); palette.push(s); } return index.get(s); };
  let ps = [], pe = [];
  const samples = trace.map(({ t, s, e, p }) => {
    const ds = s.map(named).flatMap((v, i) => (ps[i] === v ? [] : [[i, v]]));
    const de = e.flatMap((v, i) => (JSON.stringify(pe[i]) === JSON.stringify(v) ? [] : [[i, v]]));
    ps = s.map(named);
    pe = e;
    return p ? [t, ds, de, p] : [t, ds, de];
  });
  return { palette, samples };
};
const unpackTrace = ({ palette, samples }) => {
  let s = [], e = [];
  return samples.map(([t, ds, de, p]) => {
    s = [...s];
    e = [...e];
    for (const [i, v] of ds) s[i] = palette[v];
    for (const [i, v] of de) e[i] = v;
    return { t, s, e, ...(p ? { p } : {}) };
  });
};
const readTraces = () => (fs.existsSync(TRACES) ? JSON.parse(fs.readFileSync(TRACES, 'utf8')).scenarios : {});
const writeTraces = (scenarios) => fs.writeFileSync(TRACES, JSON.stringify({ version: '1.21.4', recorded: 'by squid-minecart-check.mjs --vanilla: a vanilla 1.21.4 server, read after each tick', scenarios })
  .replace(/\],\["/g, '],\n["').replace(/\],\[(\d+),\[\[/g, '],\n[$1,[[').replace(/"palette":/g, '\n"palette":') + '\n');

/** the numbers of two entities apart by more than 1e-6 (a rotation: 1e-3 of a degree, floats), or undefined */
const NAMES = ['x', 'y', 'z', 'motion x (a mob: its health)', 'motion y', 'motion z', 'yaw', 'pitch', 'on the ground', 'riders'];
const entityDifference = (a, b) => {
  if (!a || !b) return a === b ? undefined : `${a ? 'still there' : 'gone'}, vanilla: ${b ? 'still there' : 'gone'}`;
  for (let i = 0; i < b.length; i++) {
    const far = Math.abs((a[i] ?? 0) - b[i]);
    if (far > (i === 6 || i === 7 ? 1e-3 : 1e-6)) return `${NAMES[i]} ${a[i]}, vanilla ${b[i]}`;
  }
  return undefined;
};
const traceDifference = (mine, theirs) => {
  for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
    const a = mine[i], b = theirs[i];
    if (!a || !b) return `sample ${i}: ${a ? 'only Space Squid has it' : 'only vanilla has it'} (${(a ?? b).t})`;
    if (String(a.t) !== String(b.t)) return `sample ${i}: ${a.t} here, ${b.t} in vanilla`;
    for (let j = 0; j < b.s.length; j++) if (a.s[j] !== b.s[j]) return `sample ${i} (${a.t}), block ${j}: ${a.s[j]}\n    vanilla: ${b.s[j]}`;
    for (let j = 0; j < b.e.length; j++) {
      const far = entityDifference(a.e[j], b.e[j]);
      if (far) return `sample ${i} (${a.t}), entity ${j}: ${far}`;
    }
    if (b.p && JSON.stringify(a.p) !== JSON.stringify(b.p)) return `sample ${i} (${a.t}), the packets of the tick: ${a.p.join(', ')}\n    vanilla: ${b.p.join(', ')}`;
  }
  return '';
};

// ================================================================================================ what a trace does not show
/** Space Squid alone: a world left while riding, a mob saved on its cart, the cart's name; what breaks a cart and what it
 * leaves; a rider's fall, death, respawn, teleport; the distance counted; what the player was saved on and cannot ride here */
async function extras() {
  const world = path.join(scratch, 'extras');
  let stage = await squidStage(h, world);
  const { req } = h;
  const nbtOfCart = (e) => stage.serv.vehicles.toNbt(e);
  const cartsNow = () => [...stage.serv.vehicles.all];
  const at = (x, y, z) => new Vec3(x, y, z);
  const summon = async (nbt, x, y, z) => {
    const before = new Set(cartsNow());
    await stage.cmd(`summon minecart ${x.toFixed(4)} ${y.toFixed(4)} ${z.toFixed(4)} ${nbt}`);
    return cartsNow().find((c) => !before.has(c));
  };
  const go = async (n = 1) => { for (let i = 0; i < n; i++) await stage.tick(); };
  const use = async (e, mouse = 0) => { stage.bot._client.write('use_entity', { target: e.id, mouse, hand: 0, sneaking: false }); await sleep(20); };
  const itemsNear = (p, r = 3) => Object.values(stage.serv.entities).filter((e) => e.name === 'item' && e.position.distanceTo(p) < r);
  const clearItems = () => { for (const e of Object.values(stage.serv.entities)) if (e.name === 'item') e.destroy(); };

  // ---- a loop with a powered rail; the player on a cart, a pig on another named one: the world left, opened again
  for (let x = 2; x <= 9; x++) await stage.cmd(`setblock ${x} ${Y} 2 ${x === 4 ? 'powered_rail[shape=east_west]' : 'rail'}`);
  await stage.cmd(`setblock 4 ${Y - 1} 2 redstone_block`);
  for (let z = 3; z <= 6; z++) await stage.cmd(`setblock 9 ${Y} ${z} rail`);
  for (let x = 8; x >= 2; x--) await stage.cmd(`setblock ${x} ${Y} 6 rail`);
  for (let z = 5; z >= 3; z--) await stage.cmd(`setblock 2 ${Y} ${z} rail`);
  await stage.player.teleport(at(3.5, Y, 4.5));
  const ridden = await summon('{Motion:[0.2d,0.0d,0.0d]}', 3.5, ON, 2.5);
  await summon('{CustomName:\'"Wagon"\',Passengers:[{id:"minecraft:pig",NoAI:1b,Health:7f}]}', 14.5, Y, 14.5);
  await sleep(50);
  await use(ridden);
  assert.equal(stage.player.vehicle, ridden, 'a right click gets on');
  await go(30);
  await until('the client on its cart', () => stage.bot.vehicle?.id === ridden.id);
  const left = { position: ridden.position.clone(), motion: { ...ridden.motion }, uuid: ridden.uuid };
  await stage.serv.saveEverything();
  await stage.stop();
  const dat = await req('prismarine-nbt').parse(fs.readFileSync(path.join(world, 'playerdata', `${stage.player.uuid}.dat`)));
  const root = dat.parsed.value.RootVehicle?.value;
  assert.equal(root?.Entity?.value.id.value, 'minecraft:minecart', 'the player\'s data has its vehicle (RootVehicle)');
  assert.ok(Math.abs(root.Entity.value.Motion.value.value[0] - left.motion.x) < 1e-9, 'with its motion, blocks a tick');
  /** the world opened again (no tick before the check's own) */
  const reopen = async () => {
    const again = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 }, (serv) => serv.stopTickInterval());
    // (its client answers the teleports)
    playerActions(again.bot, Vec3);
    stage = { ...stage, ...again, tick: async () => { again.serv.tickCount++; again.serv.emit('tick', 0.05, again.serv.tickCount); await sleep(0); }, cmd: (c) => again.serv.commands.use(c, { player: again.player }, true) };
  };
  await reopen();
  await until('the player back on its cart', () => stage.player.vehicle?.vehicleKind === 'minecart');
  assert.equal(stage.player.vehicle.uuid, left.uuid, 'the same one');
  assert.ok(stage.player.vehicle.position.distanceTo(left.position) < 1e-9, 'where it was');
  await until('the pig back on its own', () => cartsNow().some((c) => c.passengers[0]?.name === 'pig'));
  assert.equal(cartsNow().length, 2, `the two carts, once each (${cartsNow().length})`);
  assert.equal(Object.values(stage.serv.entities).filter((e) => e.name === 'pig').length, 1, 'one pig');
  const wagon = cartsNow().find((c) => c.passengers[0]?.name === 'pig');
  assert.equal(nbtOfCart(wagon).CustomName.value, '"Wagon"', 'its name kept');
  assert.equal(wagon.passengers[0].health, 7, 'the pig as it was');
  assert.equal(stage.serv.entityFromNbt(stage.player.world, nbtOfCart(wagon)), wagon, 'one saved twice (a page closed between two saves) comes back once');
  await go(40);
  assert.ok(stage.player.vehicle.position.distanceTo(left.position) > 1, 'the ride goes on');
  await until('its client on it', () => stage.bot.vehicle?.id === stage.player.vehicle.id);
  const counted = stage.player.getStat('custom', 'minecart_one_cm');
  assert.ok(counted > 500 && counted < 2840 && !stage.player.getStat('custom', 'fly_one_cm'), `the distance counted, before and after (${counted} cm, ${stage.player.getStat('custom', 'fly_one_cm')} flown)`);
  process.stderr.write('extras: a world left while riding, opened again: the player on its cart, a pig on its own\n');

  // ---- sneaking off beside the track, a teleport off it, a cart killed under its rider, a spectator
  const { player } = stage;
  const cart = player.vehicle;
  stage.bot._client.write('entity_action', { entityId: player.id, actionId: 'start_sneaking', jumpBoost: 0 });
  await sleep(20);
  await go(1);
  assert.ok(!player.vehicle && !player.crouching && player.position.distanceTo(cart.position) > 0.9, 'sneaking gets off, beside the track');
  const remount = async (c) => {
    await go(1);
    await player.teleport(c.position.offset(1, 0, 1));
    await sleep(40);
    await use(c);
    assert.equal(player.vehicle, c, 'got on again');
  };
  await remount(cart);
  await stage.cmd(`tp ${player.username} 20.5 ${Y}.0 20.5`);
  await sleep(20);
  assert.ok(!player.vehicle && !cart.passengers.length && Math.abs(player.position.x - 20.5) < 1, `a teleport gets off (${player.position})`);
  await remount(cart);
  const under = cart.position.clone();
  await stage.cmd('kill @e[type=minecart]');
  assert.ok(!player.vehicle && cartsNow().length === 0 && player.position.distanceTo(under) < 2, 'a cart killed leaves its rider there');
  assert.equal(itemsNear(under, 30).length, 0, '/kill leaves no item');
  await until('the client off it', () => !stage.bot.vehicle);
  // ---- one that goes under its rider, whatever takes it: its client, off it where it sat, half a block into the floor, is told
  // the place it got off at, after the cart's end (else it sinks, and Space Squid takes its moves)
  const heard = [];
  stage.bot._client.on('position', (p) => heard.push(p));
  stage.bot._client.on('entity_destroy', () => heard.push('gone'));
  for (const [how, end] of Object.entries({
    'by a command': () => stage.cmd('kill @e[type=minecart]'),
    'by an explosion': (c) => stage.serv.hurt(c, 10, { cause: 'explosion' }),
    'just after the player got off': (c) => { stage.serv.vehicles.stopRiding(player); stage.serv.vehicles.remove(c); }
  })) {
    const c = await summon('{}', 5.5, Y, 10.5);
    await remount(c);
    await go(2);
    await sleep(20);
    heard.length = 0;
    await end(c);
    await sleep(20);
    assert.ok(c.removed && !player.vehicle && player.position.y === Y, `a cart gone ${how}: its rider on the floor (${player.position})`);
    const { x, y, z } = heard.at(-1) ?? {};
    assert.ok(heard.includes('gone') && player.position.distanceTo(at(x, y, z)) < 1e-9, `and its client told so (${JSON.stringify(heard)})`);
  }
  clearItems();
  const other = await summon('{}', 5.5, Y, 10.5);
  await remount(other);
  player.setGameMode(3);
  assert.ok(!player.vehicle, 'a spectator rides nothing');
  player.setGameMode(0);

  // ---- broken by hand: five blows of a bare hand well apart are not enough, close together they are; its item, its name
  const blows = async (c, gap) => { let n = 0; while (!c.removed && n < 12) { await use(c, 1); await go(gap); n++; } return n; };
  const named = await summon('{CustomName:\'"Le wagon"\'}', 24.5, Y, 20.5);
  await player.teleport(at(24.5, Y, 19));
  await sleep(40);
  await go(12);
  assert.equal(await blows(named, 12), 12, 'a blow every 12 ticks never breaks it (its damage goes down by 1 a tick)');
  assert.equal(await blows(named, 5), 8, 'one every 5 ticks: the eighth breaks it');
  const [dropped] = itemsNear(at(24.5, Y, 20.5));
  assert.equal(dropped?.item.name, 'minecart', 'its item left');
  assert.equal(req('flying-squid/dist/lib/itemNbt').textToJson(dropped.item.componentMap.get('custom_name').data), '"Le wagon"', 'its name on it');
  clearItems();
  player.setGameMode(1);
  const inCreative = await summon('{}', 24.5, Y, 20.5);
  await use(inCreative, 1);
  assert.ok(inCreative.removed && !itemsNear(at(24.5, Y, 20.5)).length, 'at once in creative, nothing left');
  // ---- by an explosion, lava, a dispenser's arrows (six a second), the void; no item without entity_drops
  const blown = await summon('{}', 24.5, Y, 26.5);
  await stage.serv.explode(player.world, at(26, Y, 26.5), 3, { breakBlocks: false });
  assert.ok(blown.removed && itemsNear(at(24.5, Y, 26.5)).length === 1, 'an explosion breaks it, its item left');
  clearItems();
  stage.serv.setGameRule('entity_drops', false);
  await stage.cmd(`setblock 24 ${Y} 30 lava`);
  const burnt = await summon('{}', 24.5, Y, 30.5);
  await go(4);
  assert.ok(burnt.removed && !itemsNear(at(24.5, Y, 30.5)).length, 'lava does, entity_drops off: nothing left');
  stage.serv.setGameRule('entity_drops', true);
  const shot = await summon('{}', 24.5, Y, 34.5);
  for (let i = 0; i < 6 && !shot.removed; i++) {
    stage.serv.projectiles.launchFrom({ kind: 'arrow', name: 'arrow', world: player.world, from: at(22, Y + 0.4, 34.5), velocity: at(40, 0, 0) });
    await go(3);
  }
  assert.ok(shot.removed, 'arrows do');
  const lost = await summon('{}', 24.5, -127.95, 34.5);
  await go(4);
  assert.ok(lost.removed, 'the void takes it');
  clearItems();

  // ---- a rider's fall with its cart, its death
  player.setGameMode(0);
  player.updateHealth(20);
  const falling = await summon('{}', 12.5, Y + 12, 26.5);
  await player.teleport(at(12.5, Y + 12, 25));
  await sleep(40);
  await use(falling);
  // (read as it lands: its health comes back by itself after)
  for (let i = 0; i < 40 && player.health === 20; i++) await go();
  // (as the cow of riderFalls from the same height)
  assert.equal(player.health, 11, `a fall of 12 blocks hurts the rider 9 (${player.health})`);
  assert.equal(player.vehicle, falling, 'still on it');
  await stage.serv.hurt(player, 100, { cause: 'generic_kill' });
  assert.ok(player.dead, 'dead on its cart');
  await go(21);
  assert.ok(!player.vehicle && !falling.passengers.length, 'off it 20 ticks after its death');
  // ---- its Respawn asked for before those 20 ticks (Auto Respawn, immediate_respawn, a server late): off its cart too
  const respawn = async () => { stage.bot._client.write('client_command', { actionId: 0 }); await sleep(100); };
  await respawn();
  for (const ticks of [0, 2]) {
    const last = await summon('{}', 12.5, Y, 26.5);
    await remount(last);
    await go(12);
    await stage.serv.hurt(player, 100, { cause: 'generic_kill' });
    assert.ok(player.dead && player.vehicle === last, 'dead on it');
    await go(ticks);
    await respawn();
    await go(3);
    assert.ok(!player.dead && !player.vehicle && !last.passengers.length && player.position.distanceTo(last.position) > 5, `a respawn ${ticks} ticks after a death on a cart: at the spawn point, on nothing (${player.position}, ${player.vehicle?.name})`);
    await sleep(40);
    const to = player.position.offset(0.2, 0, 0);
    stage.bot._client.write('position', { x: to.x, y: to.y, z: to.z, flags: { onGround: true, hasHorizontalCollision: false } });
    await sleep(40);
    assert.ok(player.position.distanceTo(to) < 1e-6, `its moves taken again (${player.position}, asked ${to})`);
    last.destroy();
  }

  // ---- a cart put away with its chunk is not destroyed (what a chest's holds would fall out at each time)
  const { minecart } = stage.serv.vehicles.kinds;
  const removals = [];
  minecart.removed = (c, { destroyed }) => { removals.push(destroyed); };
  const stays = await summon('{}', 24.5, Y, 40.5);
  (await summon('{}', 24.5, Y, 44.5)).kill();
  assert.deepEqual(removals, [true], 'a cart killed is destroyed');
  await player.teleport(at(600.5, Y, 600.5));
  await until('the cart put away with its chunk', () => stays.removed, 8000);
  assert.ok(removals.length > 1 && !removals.slice(1).includes(true), `those put away are not (${removals})`);
  delete minecart.removed;
  await player.teleport(at(8.5, Y, 30.5));
  await sleep(300);

  // ---- saved on what is not ridden here (a world of the game's left on a horse, in a boat with a chest): nowhere else in the
  // world's data than the player's, it is put with its chunk's entities, once, whole, and stays there
  const nbt = req('prismarine-nbt');
  const Anvil = createRequire(req.resolve('flying-squid/package.json'))('prismarine-provider-anvil').Anvil('1.21.4');
  const file = path.join(world, 'playerdata', `${player.uuid}.dat`);
  const readPlayer = async () => (await nbt.parse(fs.readFileSync(file))).parsed;
  // (the player's own save as it leaves: written after the server has stopped)
  const leave = async () => { await stage.serv.saveEverything(); await stage.stop(); await sleep(400); };
  const string = (value) => ({ type: 'string', value }), compound = (value) => ({ type: 'compound', value });
  const saddle = compound({ id: string('minecraft:saddle'), count: { type: 'int', value: 1 } });
  await leave();
  for (const [n, vehicle] of [[1, { id: string('minecraft:horse'), CustomName: string('"Ficelle"'), SaddleItem: saddle }], [2, { id: string('minecraft:oak_chest_boat'), Items: { type: 'list', value: { type: 'compound', value: [{ Slot: { type: 'byte', value: 3 }, ...saddle.value }] } } }]]) {
    const data = await readPlayer();
    const UUID = { type: 'intArray', value: [11, 22, 33, n] };
    Object.assign(vehicle, { Pos: data.value.Pos, UUID });
    data.value.RootVehicle = compound({ Attach: UUID, Entity: compound(vehicle) });
    fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(data)));
    const [x, , z] = vehicle.Pos.value.value.map((v) => Math.floor(v / 16));
    for (const time of ['first', 'second']) {
      await reopen();
      const { player: rider } = stage, dir = stage.serv.entitiesDirOf(rider.world);
      await until('the vehicle out of the player\'s data', () => !rider.savedRootVehicle);
      await go(5);
      await leave();
      assert.ok(!(await readPlayer()).value.RootVehicle, 'the player rides nothing');
      const found = ((await new Anvil(dir).loadRaw(x, z))?.value?.Entities?.value?.value ?? []).filter((e) => e.id.value === vehicle.id.value);
      assert.equal(found.length, 1, `${vehicle.id.value} in the world's entities once, the ${time} time`);
      for (const [key, value] of Object.entries(vehicle)) if (key !== 'Pos') assert.deepEqual(found[0][key], value, `its ${key} as it was`);
    }
  }
}

/** The versions single player offers beside 1.21.4: the same track ridden the same way, and every packet of it written as
 * the version's (a player of a world opened to LAN gets them serialized) */
async function versions() {
  const places = {};
  for (const version of (arg('--versions') ?? '1.21.4,1.21.6,1.20.4,1.16.5,1.12.2,1.8.8').split(',')) {
    const { serv, bot, player, stop } = await h.start(path.join(scratch, `v${version}`), { gameMode: 1, version, 'view-distance': 4, 'simulation-distance': 8 }, (s) => s.stopTickInterval());
    const { mcData } = serv;
    const flat = serv.supportFeature('theFlattening');
    const nameOf = (n) => (mcData.blocksByName[n] ? n : { powered_rail: 'golden_rail' }[n]);
    const state = (n) => { const b = mcData.blocksByName[nameOf(n)]; return flat ? b.defaultState : b.id << 4; };
    const set = (x, y, z, n) => serv.setBlock(player.world, new Vec3(x, y, z), n === 'air' ? 0 : state(n));
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };
    const serializer = h.req('minecraft-protocol').createSerializer({ state: 'play', isServer: true, version, customPackets: {} });
    const bad = [], told = new Set(), cartIds = new Set();
    serv.on('newEntity', (e) => { if (e.type === 'object') cartIds.add(e.id); });
    const TOLD = [...CART_PACKETS, 'entity_teleport', 'attach_entity'];
    for (const name of TOLD) {
      bot._client.on(name, (params) => {
        const ids = [params.entityId, params.vehicleId, ...(params.entityIds ?? [])];
        if (!ids.some((id) => cartIds.has(id))) return;
        told.add(name);
        try { serializer.createPacketBuffer({ name, params }); } catch (e) { bad.push(`${name} ${JSON.stringify(params)}: ${e.message}`); }
      });
    }
    // (what a player who joins the world is told of the others, a place whole too: written as the version's)
    const pig = Object.values(mcData.entitiesByName).find((e) => /^pig$/i.test(e.name));
    const stack = new serv.PrismarineItem(mcData.itemsByName.stick.id, 1);
    for (const e of [player, serv.spawnMob(pig.id, player.world, player.position), serv.spawnObject(serv.entityTypeId(['item'], 'object'), player.world, player.position, { item: stack })]) {
      for (const [name, params] of [[e.spawnPacketName, e.getSpawnPacket()], h.req('flying-squid/dist/lib/modules/updatePositions').placePacket(serv, e)]) {
        try { serializer.createPacketBuffer({ name, params }); } catch (err) { bad.push(`${name} of ${e.name ?? e.type}: ${err.message}`); }
      }
      if (e !== player) e.destroy();
    }
    // (a floor, a loop of rails set one by one, a powered one lit from under, a detector rail)
    const y0 = 60;
    await player.teleport(new Vec3(8.5, y0 + 1, 8.5));
    await sleep(100);
    for (let x = 0; x <= 15; x++) for (let z = 0; z <= 15; z++) await set(x, y0, z, 'stone');
    await set(4, y0, 2, 'redstone_block');
    const y = y0 + 1;
    for (let x = 2; x <= 9; x++) await set(x, y, 2, x === 4 ? 'powered_rail' : x === 7 ? 'detector_rail' : 'rail');
    for (let z = 3; z <= 6; z++) await set(9, y, z, 'rail');
    for (let x = 8; x >= 2; x--) await set(x, y, 6, 'rail');
    for (let z = 5; z >= 3; z--) await set(2, y, z, 'rail');
    await tick();
    const { engine } = serv.vehicles;
    const L = engine.level(player.world);
    const rail = (x, z) => { const s = L.getBlockState({ x, y, z }); return [engine.states.get(s, 'shape'), engine.states.get(s, 'powered')]; };
    assert.deepEqual([rail(2, 2)[0], rail(9, 2)[0], rail(9, 6)[0], rail(2, 6)[0], rail(6, 2)[0], rail(9, 4)[0]], ['south_east', 'south_west', 'north_west', 'north_east', 'east_west', 'north_south'], `${version}: the rails join`);
    assert.deepEqual([rail(4, 2), rail(7, 2)], [['east_west', true], ['east_west', false]], `${version}: the powered rail is on, the detector off`);
    // (a cart put on by hand)
    const item = mcData.itemsByName.minecart;
    player.inventory.updateSlot(36, new serv.PrismarineItem(item.id, 1));
    player.heldItemSlot = 0;
    const cursor = serv.supportFeature('blockPlaceHasIntCursor') ? 8 : 0.5;
    await sleep(30);
    bot._client.write('block_place', { hand: 0, location: { x: 3, y, z: 2 }, direction: 1, cursorX: cursor, cursorY: 1, cursorZ: cursor, insideBlock: false, worldBorderHit: false, sequence: 1, heldItem: undefined });
    await sleep(60);
    const [cart] = serv.vehicles.all;
    assert.ok(cart, `${version}: a cart put on a rail`);
    assert.deepEqual([cart.position.x, cart.position.y, cart.position.z], [3.5, y + 0.0625, 2.5], `${version}: on it`);
    bot._client.write('use_entity', { target: cart.id, mouse: 0, hand: 0, sneaking: false, x: 0, y: 0, z: 0 });
    await sleep(20);
    assert.equal(player.vehicle, cart, `${version}: got on`);
    cart.motion.x = 0.2;
    let pressed = false;
    const path_ = [];
    for (let i = 0; i < 90; i++) {
      await tick();
      pressed ||= rail(7, 2)[1];
      path_.push([cart.position.x, cart.position.y, cart.position.z]);
    }
    places[version] = path_;
    assert.ok(pressed, `${version}: the detector rail on under it`);
    const off = path_.findIndex((p, i) => p.some((v, k) => Math.abs(v - places['1.21.4'][i][k]) > 1e-6));
    assert.equal(off, -1, `${version}: another way than in 1.21.4 from tick ${off} (${path_[off]}, ${places['1.21.4'][off]})`);
    await within(until('mounted', () => bot.vehicle?.id === cart.id), `${version}: its client on it`);
    if (mcData.protocol.play.toServer.types.packet_steer_vehicle && !mcData.version['>=']('1.21.3')) bot._client.write('steer_vehicle', { sideways: 0, forward: 0, jump: 2 });
    else if (mcData.version['>=']('1.21.6')) bot._client.write('player_input', { inputs: { shift: true } });
    else bot._client.write('entity_action', { entityId: player.id, actionId: 'start_sneaking', jumpBoost: 0 });
    await sleep(20);
    await tick(2);
    await sleep(60);
    assert.ok(!player.vehicle && !bot.vehicle, `${version}: got off (${player.vehicle?.name}, ${bot.vehicle?.name})`);
    // (hit in survival — its data told —, then broken at once in creative)
    for (const mode of [0, 1]) {
      player.gameMode = mode;
      bot._client.write('use_entity', { target: cart.id, mouse: 1, sneaking: false });
      await sleep(40);
      await tick(4);
      await sleep(20);
    }
    assert.ok(cart.removed && told.has('entity_metadata') && told.has('entity_destroy'), `${version}: broken (${[...told]})`);
    assert.deepEqual(bad, [], `${version}: packets its protocol does not write`);
    await set(8, y0, 6, 'air');
    assert.equal(L.getBlockState({ x: 8, y, z: 6 }), 0, `${version}: a rail without its block goes`);
    await stop();
    process.stderr.write(`versions: ${version} as 1.21.4 (${[...told].join(', ')})\n`);
  }
}

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const only = arg('--only')?.split(',');
  const names = Object.keys(SCENARIOS).filter((n) => !only || only.includes(n));
  if (args.includes('--vanilla')) {
    const port = Number(arg('--port') ?? 26101);
    const server = await vanillaServer(port, path.join(scratch, 'vanilla'));
    server.port = port;
    const registry = h.req('prismarine-registry')('1.21.4');
    const recorded = readTraces();
    try {
      for (const name of names) {
        const { d, trace, stop } = await vanillaDriver(server, name, registry);
        try { await SCENARIOS[name](d); } finally { await stop(); }
        recorded[name] = packTrace(trace());
        process.stderr.write(`vanilla ${name}: ${trace().length} samples\n`);
        writeTraces(recorded);
      }
    } finally { await server.stopServer(); }
    return;
  }
  const recorded = readTraces();
  const failures = [];
  if (!only || only.includes('extras')) {
    await extras();
    process.stderr.write('extras: got off by sneaking, a teleport, a kill; what breaks a cart and what it leaves; a rider\'s fall and death\n');
  }
  if (!only || only.includes('versions')) await versions();
  for (const name of names) {
    const { d, trace, errors, stop } = await squidDriver(name);
    try { await SCENARIOS[name](d); } finally { await stop(); }
    const diff = recorded[name] ? traceDifference(trace(), unpackTrace(recorded[name])) : 'no vanilla trace recorded';
    if (errors.length) failures.push(`${name}: ${errors[0]}`);
    if (diff) failures.push(`${name}: ${diff}`);
    process.stderr.write(`${name}: ${diff ? 'DIFFERS' : 'as vanilla'} (${trace().length} samples)\n`);
    if (args.includes('--print')) {
      const theirs = recorded[name] ? unpackTrace(recorded[name]) : [];
      trace().forEach((a, i) => process.stderr.write(`  ${a.t}\t${a.s.join(' | ')}\n${a.e.map((e, j) => `    ${j} ${JSON.stringify(e)}\n      ${JSON.stringify(theirs[i]?.e[j])}`).join('\n')}\n`));
    }
  }
  assert.deepEqual(failures, [], `Space Squid's minecarts are not the game's:\n${failures.join('\n')}`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-minecart-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-minecart-check FAILED: ${err?.stack ?? err}\n(kept in ${scratch})\n`);
  process.exit(1);
});
