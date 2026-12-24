#!/usr/bin/env node
// The browser's single player minecarts and rails (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/vehicles/,
// dist/lib/redstone/rails.js) against the game's own: tracks set by commands and by a player's hand, carts summoned, put on
// rails, pushed, ridden, broken — the same on both servers —, each cart's place, motion, rotation and ground, each rail's
// state read after every tick and compared with what a vanilla 1.21.4 server did (tools/minecraft/squid-minecart-traces.json,
// recorded with --vanilla); of the carts that carry something, what they hold — each slot, the fuel, the fuse, a command's
// count, a spawner's delay — read with it. Then what a trace does not show: (extras) what the players are told, a world saved
// and opened again while riding, mobs saved as passengers, what breaks a cart and what it leaves, the place its rider is told
// when it goes, a rider's fall and its respawn, a vehicle that is not played kept; (kinds) each kind saved, a loot table, a
// window, TNT set off, a command edited, a mineshaft's cart; (saves) what a cart holds never lost nor doubled: by a page
// closed without leaving the world, by a value out of range, by a click (in a cart that has just gone too), in the versions
// before 1.17; (versions) the older ones.
//   node tools/minecraft/squid-minecart-check.mjs <client tree> [--squid <copy>] [--anvil <copy>] [--windows <copy>] [--only <scenario>,…] [--print]
//   node tools/minecraft/squid-minecart-check.mjs <client tree> --vanilla [--port 26101]   records the traces: a scratch
//     vanilla 1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1; its game frozen and stepped a tick
//     at a time (/tick) — but a cart a player rides, which the game never freezes, and what the clients are told: read on the running game, slowed
//     down
// --squid, --anvil, --windows: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { loadSquid, sleep, until, within } from './squid-harness.mjs';
import { FLOOR_Y, playerActions, squidStage, useCommand, vanillaStage } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--anvil', '--windows', '--only', '--port', '--versions'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-minecart-traces.json');
const scratch = `/tmp/orthros-scratch/squid-minecart-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid'), anvil: arg('--anvil'), windows: arg('--windows') });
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
  },
  /** carts with a chest: the fuller, the sooner they stop; a detector rail's comparator reads each; a loaded one pushed by
   * an empty one, one under water */
  async chestCarts(d) {
    const stacks = (n, count = 64) => `Items:[${Array.from({ length: n }, (_, i) => `{Slot:${i}b,id:"minecraft:stone",count:${count}}`).join(',')}]`;
    for (const [i, items] of ['Items:[]', stacks(1, 1), stacks(13), stacks(27), 'Items:[{Slot:4b,id:"minecraft:ender_pearl",count:16},{Slot:9b,id:"minecraft:iron_sword",count:1}]'].entries()) {
      const z = 2 + i * 3;
      await d.cmd(`fill 1 ${Y} ${z} 28 ${Y} ${z} rail[shape=east_west]`);
      await d.cmd(`setblock 12 ${Y} ${z} detector_rail[shape=east_west]`);
      await d.cmd(`setblock 12 ${Y} ${z + 1} comparator[facing=north]`);
      await d.cmd(`setblock 12 ${Y} ${z + 2} redstone_wire`);
      await d.cart(`c${i}`, 2.5, ON, z + 0.5, `{Motion:[0.32d,0.0d,0.0d],${items}}`, 'chest_minecart');
    }
    await d.watch([0, 1, 2, 3, 4].map((i) => [12, Y, 4 + i * 3]));
    await d.ticks(70);
    await d.cmd(`fill 1 ${Y} 20 20 ${Y} 20 rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 20.5, '{Motion:[0.4d,0.0d,0.0d]}');
    await d.cart('b', 7.5, ON, 20.5, `{${stacks(20)}}`, 'chest_minecart');
    await d.cmd(`fill 3 ${Y} 23 18 ${Y} 25 glass`);
    await d.cmd(`fill 4 ${Y} 24 17 ${Y} 24 rail[shape=east_west,waterlogged=true]`);
    await d.cart('w', 5.5, ON, 24.5, '{Motion:[0.3d,0.0d,0.0d]}', 'chest_minecart');
    await d.ticks(60);
  },
  /** carts with a hopper: stacks lying along the rail taken in, a chest above emptied an item a tick, stopped by a powered
   * activator rail until one that is off; hoppers taking from a cart above and giving to one below, a dropper into one */
  async hopperCarts(d) {
    await d.cmd(`fill 1 ${Y} 2 28 ${Y} 2 rail[shape=east_west]`);
    for (const [x, id, count] of [[6, 'stone', 5], [9, 'diamond', 3], [12, 'stone', 64], [17, 'dirt', 7], [23, 'dirt', 9]])
      await d.cmd(`summon item ${x}.5 ${Y} 2.5 {Item:{id:"minecraft:${id}",count:${count}},PickupDelay:32767s,Motion:[0.0d,0.0d,0.0d]}`);
    await d.cmd(`setblock 15 ${Y} 2 activator_rail[shape=east_west]`);
    await d.cmd(`setblock 15 ${Y - 1} 2 redstone_block`);
    await d.cmd(`setblock 20 ${Y} 2 activator_rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 2.5, '{Motion:[0.4d,0.0d,0.0d]}', 'hopper_minecart');
    // (a chest above the rail; a double one, of two halves)
    await d.cmd(`fill 1 ${Y} 6 5 ${Y} 6 rail[shape=east_west]`);
    await d.cmd(`setblock 3 ${Y + 1} 6 chest[facing=north,type=left]`);
    await d.cmd(`setblock 4 ${Y + 1} 6 chest[facing=north,type=right]`);
    await d.fill([3, Y + 1, 6], 'cobblestone', 5);
    await d.fill([4, Y + 1, 6], 'oak_planks', 3);
    await d.cart('b', 3.5, ON, 6.5, '{}', 'hopper_minecart');
    // (hoppers: under a cart with a chest, onto one, beside one; a dropper)
    await d.cmd(`setblock 10 ${Y - 1} 6 hopper[facing=down]`);
    await d.cmd(`setblock 10 ${Y} 6 rail`);
    await d.cart('c', 10.5, ON, 6.5, '{Items:[{Slot:3b,id:"minecraft:apple",count:4},{Slot:8b,id:"minecraft:bread",count:2}]}', 'chest_minecart');
    await d.cmd(`setblock 15 ${Y} 6 rail`);
    await d.cmd(`setblock 15 ${Y + 1} 6 hopper[facing=down]`);
    await d.fill([15, Y + 1, 6], 'carrot', 6);
    await d.cart('e', 15.5, ON, 6.5, '{Items:[{Slot:0b,id:"minecraft:apple",count:4},{Slot:2b,id:"minecraft:carrot",count:63}]}', 'chest_minecart');
    await d.cmd(`setblock 20 ${Y} 6 rail`);
    await d.cmd(`setblock 21 ${Y} 6 dropper[facing=west]`);
    await d.fill([21, Y, 6], 'potato', 9);
    await d.cart('f', 20.5, ON, 6.5, '{}', 'hopper_minecart');
    // (a cart with a hopper under one with a chest)
    await d.cart('g', 25.5, Y, 6.5, '{NoGravity:1b,Enabled:1b}', 'hopper_minecart');
    await d.cart('h', 25.5, Y + 1, 6.5, '{NoGravity:1b,Items:[{Slot:1b,id:"minecraft:apple",count:3}]}', 'chest_minecart');
    await d.slots([[3, Y + 1, 6], [4, Y + 1, 6], [10, Y - 1, 6], [15, Y + 1, 6], [21, Y, 6]]);
    await d.ticks(12);
    await d.cmd(`setblock 22 ${Y} 6 redstone_block`);
    await d.ticks(8);
    await d.cmd(`setblock 22 ${Y} 6 air`);
    await d.ticks(8);
    await d.cmd(`setblock 22 ${Y} 6 redstone_block`);
    await d.ticks(70);
    await d.cmd('kill @e[type=item]');
  },
  /** rails a piston moves with what bears them, a cart on each: a rail alone pushed along, one on a slime block sideways, a
   * detector rail lifted by its stone (the rail set down before the block under it), and back */
  async railsPushed(d) {
    await d.cmd(`setblock 1 ${Y} 73 piston[facing=east]`);
    await d.cmd(`setblock 2 ${Y} 73 rail[shape=east_west]`);
    await d.cart('a', 2.5, ON, 73.5);
    await d.cmd(`setblock 11 ${Y} 73 piston[facing=east]`);
    await d.cmd(`setblock 12 ${Y} 73 slime_block`);
    await d.cmd(`setblock 12 ${Y + 1} 73 rail[shape=north_south]`);
    await d.cart('b', 12.5, ON + 1, 73.5);
    await d.cmd(`setblock 18 ${Y} 73 sticky_piston[facing=up]`);
    await d.cmd(`setblock 18 ${Y + 1} 73 stone`);
    await d.cmd(`setblock 18 ${Y + 2} 73 detector_rail[shape=east_west]`);
    await d.cart('c', 18.5, ON + 2, 73.5);
    await d.cmd(`setblock 24 ${Y} 73 piston[facing=south]`);
    await d.cmd(`setblock 24 ${Y} 74 detector_rail[shape=north_south]`);
    await d.cart('e', 24.5, ON, 74.5);
    await d.watch([[2, Y, 73], [3, Y, 73], [12, Y, 73], [13, Y, 73], [12, Y + 1, 73], [13, Y + 1, 73], [18, Y + 2, 73], [18, Y + 3, 73], [24, Y, 74], [24, Y, 75]]);
    await d.ticks(4);
    const power = [[1, Y, 74], [11, Y, 74], [18, Y, 74], [23, Y, 73]];
    for (const at of power) await d.cmd(`setblock ${at.join(' ')} redstone_block`);
    await d.ticks(20);
    for (const at of power) await d.cmd(`setblock ${at.join(' ')} air`);
    await d.ticks(20);
  },
  /** the other way about: what bears a rail taken from under it, another block on its way there or not (gone: that one is not
   * in its place yet); a slope's upper block; a rail on slime in the air, pushed and pulled back */
  async railsLeft(d) {
    await d.cmd(`setblock 1 ${Y} 63 sticky_piston[facing=east]`);
    await d.cmd(`fill 2 ${Y} 63 3 ${Y} 63 stone`);
    await d.cmd(`fill 2 ${Y + 1} 63 3 ${Y + 1} 63 rail[shape=north_south]`);
    await d.cmd(`setblock 11 ${Y + 2} 73 sticky_piston[facing=east]`);
    await d.cmd(`setblock 12 ${Y + 2} 73 slime_block`);
    await d.cmd(`setblock 12 ${Y + 3} 73 rail[shape=north_south]`);
    await d.cart('b', 12.5, ON + 3, 73.5);
    await d.cmd(`fill 18 ${Y} 60 19 ${Y} 60 stone`);
    await d.cmd(`setblock 18 ${Y + 1} 60 powered_rail[shape=north_south]`);
    await d.cmd(`setblock 18 ${Y} 61 powered_rail[shape=ascending_north]`);
    await d.cmd(`setblock 17 ${Y} 60 piston[facing=east]`);
    await d.watch([[2, Y, 63], [3, Y, 63], [4, Y, 63], [2, Y + 1, 63], [3, Y + 1, 63], [12, Y + 2, 73], [13, Y + 2, 73], [12, Y + 3, 73], [13, Y + 3, 73], [18, Y + 1, 60], [18, Y, 60], [18, Y, 61]]);
    await d.ticks(4);
    const power = [[1, Y, 64], [11, Y + 2, 74], [17, Y, 61]];
    for (const at of power) await d.cmd(`setblock ${at.join(' ')} redstone_block`);
    await d.ticks(20);
    for (const at of power) await d.cmd(`setblock ${at.join(' ')} air`);
    await d.ticks(20);
  },
  /** carts with a furnace: burning, along a curve and a slope, until the fuel ends; pushing another cart; lit by hand, away
   * from the player, turned back by hand; in water */
  async furnaceCarts(d) {
    for (let x = 2; x <= 10; x++) await d.cmd(`setblock ${x} ${Y} 2 rail`);
    for (let z = 3; z <= 6; z++) await d.cmd(`setblock 10 ${Y} ${z} rail`);
    await d.cmd(`setblock 10 ${Y} 7 stone`);
    await d.cmd(`setblock 10 ${Y + 1} 7 rail`);
    for (let z = 8; z <= 14; z++) await d.cmd(`setblock 10 ${Y} ${z} rail`);
    await d.cart('a', 2.5, ON, 2.5, '{Fuel:60s,PushX:1.0d,PushZ:0.0d}', 'furnace_minecart');
    await d.cmd(`fill 13 ${Y} 2 29 ${Y} 2 rail[shape=east_west]`);
    await d.cmd(`setblock 30 ${Y} 2 stone`);
    await d.cart('b', 14.5, ON, 2.5, '{Fuel:90s,PushX:0.5d,PushZ:0.25d}', 'furnace_minecart');
    await d.cart('c', 17.5, ON, 2.5);
    await d.cart('e', 28.5, ON, 2.5, '{Motion:[-0.2d,0.0d,0.0d]}', 'chest_minecart');
    await d.cmd(`fill 13 ${Y} 6 24 ${Y} 6 rail[shape=east_west]`);
    await d.cart('f', 18.5, ON, 6.5, '{}', 'furnace_minecart');
    await d.cmd(`fill 13 ${Y} 9 26 ${Y} 11 glass`);
    await d.cmd(`fill 14 ${Y} 10 25 ${Y} 10 rail[shape=east_west,waterlogged=true]`);
    await d.cart('w', 15.5, ON, 10.5, '{Fuel:200s,PushX:1.0d,PushZ:0.0d}', 'furnace_minecart');
    await d.ticks(20);
    await d.interact('f', { item: 'coal', from: [17.5, Y, 8.5] });
    await d.ticks(20);
    await d.interact('f', { item: 'stick', from: [25.5, Y, 8.5] });
    await d.ticks(30);
    await d.interact('f', { item: 'charcoal', from: [25.5, Y, 4.5] });
    await d.ticks(45);
  },
  /** TNT carts: primed by an activator rail, the rails and what holds them kept, carts around pushed by the blast (those that
   * cannot be hurt: in the open, behind a wall, half hidden); by a fall from 3 blocks, on slime too, not from less; into a
   * wall at speed; by its fuse */
  async tntCarts(d) {
    await d.cmd(`fill 0 ${Y - 1} 0 31 ${Y - 1} 40 obsidian`);
    await d.cmd(`fill 1 ${Y} 6 12 ${Y} 6 rail[shape=east_west]`);
    await d.cmd(`setblock 4 ${Y} 6 activator_rail[shape=east_west]`);
    await d.cmd(`setblock 4 ${Y - 1} 6 redstone_block`);
    await d.watch([[1, Y, 6], [3, Y, 6], [4, Y, 6], [4, Y - 1, 6], [5, Y, 6]]);
    // (its power by its speed is drawn at random)
    const steady = 'explosion_speed_factor:0.0f';
    await d.cart('a', 2.5, ON, 6.5, `{Motion:[0.05d,0.0d,0.0d],${steady}}`, 'tnt_minecart');
    const kept = '{Invulnerable:1b,NoGravity:1b}';
    await d.cart('b', 6.3, Y + 2, 9.2, kept);
    await d.cmd(`fill 2 ${Y} 3 6 ${Y} 3 obsidian`);
    await d.cart('c', 4.4, Y, 1.7, kept);
    await d.cmd(`fill 0 ${Y} 9 2 ${Y + 2} 9 obsidian`);
    await d.cart('e', 2.4, Y + 0.4, 10.6, kept);
    await d.cart('f', 4.5, Y + 3.2, 6.5, kept, 'chest_minecart');
    await d.cart('g', 11.1, Y, 6.5);
    await d.ticks(100);
    // (falls: onto obsidian, slime, a bit less than 3 blocks)
    await d.cmd(`setblock 14 ${Y - 1} 18 slime_block`);
    await d.cart('h', 4.5, Y + 3.3, 18.5, `{${steady}}`, 'tnt_minecart');
    await d.cart('i', 14.5, Y + 9, 18.5, `{${steady}}`, 'tnt_minecart');
    await d.cart('j', 24.5, Y + 2.5, 18.5, `{${steady}}`, 'tnt_minecart');
    await d.ticks(30);
    // (a wall: slowly, at speed; a fuse)
    await d.cmd(`fill 10 ${Y} 24 10 ${Y + 1} 38 obsidian`);
    await d.cart('k', 8.5, Y, 25.5, `{Motion:[0.3d,0.0d,0.0d],${steady}}`, 'tnt_minecart');
    await d.cart('l', 7.9, Y, 35.2, `{Motion:[0.4d,0.0d,0.25d],${steady}}`, 'tnt_minecart');
    await d.cart('m', 25.5, Y, 25.5, `{fuse:12,explosion_power:1.0f,${steady}}`, 'tnt_minecart');
    await d.cart('n', 25.5, Y + 0.2, 28.9, kept);
    // (a stalagmite's tip: two blocks more)
    await d.cmd(`setblock 17 ${Y} 45 pointed_dripstone`);
    await d.cart('o', 17.5, Y + 2.2, 45.5, `{${steady}}`, 'tnt_minecart');
    await d.ticks(30);
    await d.cmd('kill @e[type=item]');
  },
  /** carts with a command block: run every 4 ticks on a powered activator rail, its success count read by a comparator
   * through a detector rail; not on one that is off */
  async commandCarts(d) {
    await d.cmd(`fill 1 ${Y} 2 20 ${Y} 2 rail[shape=east_west]`);
    await d.cmd(`fill 4 ${Y} 2 6 ${Y} 2 activator_rail[shape=east_west]`);
    await d.cmd(`setblock 5 ${Y - 1} 2 redstone_block`);
    await d.cmd(`setblock 10 ${Y} 2 detector_rail[shape=east_west]`);
    await d.cmd(`setblock 10 ${Y} 3 comparator[facing=north]`);
    await d.cmd(`setblock 10 ${Y} 4 redstone_wire`);
    await d.watch([[10, Y, 4], [8, Y, 8], [12, Y, 8]]);
    await d.cart('a', 1.5, ON, 2.5, `{Motion:[0.4d,0.0d,0.0d],Command:"setblock 8 ${Y} 8 stone"}`, 'command_block_minecart');
    await d.cmd(`setblock 2 ${Y} 12 activator_rail`);
    await d.cmd(`setblock 2 ${Y - 1} 12 redstone_block`);
    await d.cart('b', 2.5, ON, 12.5, `{Command:"/setblock 12 ${Y} 8 stone"}`, 'command_block_minecart');
    await d.cmd(`setblock 6 ${Y} 12 activator_rail`);
    await d.cart('c', 6.5, ON, 12.5, `{Command:"setblock 12 ${Y} 9 stone"}`, 'command_block_minecart');
    await d.ticks(6);
    await d.cmd(`setblock 12 ${Y} 8 air`);
    await d.ticks(40);
  },
  /** a cart with a spawner: each time its delay is over, the entity it holds where that says, until there are enough */
  async spawnerCart(d) {
    await d.stand([6.5, Y, 6.5]);
    await d.cart('a', 4.5, Y, 4.5, `{Delay:5s,MinSpawnDelay:9s,MaxSpawnDelay:9s,SpawnCount:2s,MaxNearbyEntities:3s,RequiredPlayerRange:16s,SpawnRange:4s,SpawnData:{entity:{id:"minecraft:pig",NoAI:1b,Pos:[6.5d,${Y}.0d,2.5d]},custom_spawn_rules:{}}}`, 'spawner_minecart');
    await d.cart('b', 25.5, Y, 25.5, `{Delay:3s,MinSpawnDelay:9s,MaxSpawnDelay:9s,SpawnCount:1s,RequiredPlayerRange:16s,SpawnData:{entity:{id:"minecraft:cow",NoAI:1b,Pos:[24.5d,${Y}.0d,22.5d]},custom_spawn_rules:{}}}`, 'spawner_minecart');
    for (const [i, x] of [2.5, 7.5].entries()) await d.mob(`p${i}`, 'pig', x, Y, 6.5);
    await d.count('pig', 'cow');
    await d.ticks(45);
  },
  /** each put on rails by hand and by dispensers, its item's name kept */
  async placingKinds(d) {
    for (const [i, kind] of KIND_ITEMS.entries()) {
      const z = 2 + i * 4;
      await d.cmd(`fill 2 ${Y} ${z} 4 ${Y} ${z} rail[shape=east_west]`);
      await d.place(kind, [3, Y, z], { yaw: 0, pitch: 60, face: 1, cursor: [0.5, 0.0625, 0.5] });
      await d.trackNew(`h${i}`, kind, [3.5, Y, z + 0.5]);
      await d.cmd(`setblock 12 ${Y} ${z} dispenser[facing=east]`);
      await d.cmd(`setblock 13 ${Y} ${z} rail[shape=east_west]`);
      await d.fill([12, Y, z], kind);
      await d.cmd(`setblock 12 ${Y} ${z + 1} redstone_block`);
    }
    await d.ticks(5);
    for (const [i, kind] of KIND_ITEMS.entries()) await d.trackNew(`d${i}`, kind, [13.6, Y, 2.5 + i * 4]);
    await d.ticks(3);
  },
  /** what each leaves: broken by hand, at once in creative, by a cactus, without the entity_drops rule, by /kill */
  async leaving(d) {
    const holding = { chest_minecart: 'Items:[{Slot:3b,id:"minecraft:stone",count:64},{Slot:9b,id:"minecraft:apple",count:7}]', hopper_minecart: 'Items:[{Slot:1b,id:"minecraft:dirt",count:40}]', spawner_minecart: 'Delay:9999s' };
    const kinds = [...KIND_ITEMS, 'spawner_minecart'];
    const at = (i) => [3.5 + i * 4, Y, 4.5];
    const put = async (more) => {
      for (const [i, kind] of kinds.entries()) await d.cart(`${more}${i}`, ...at(i), `{CustomName:'"x"'${holding[kind] ? `,${holding[kind]}` : ''}}`, kind);
      await d.ticks(1);
    };
    const gather = async (label) => { await d.items(label); await d.cmd('kill @e[type=item]'); };
    /** (a sword's blow, once it is ready, breaks each: from where the player picks nothing up) */
    const blows = async (more, label) => { for (const [i, kind] of kinds.entries()) { await d.ticks(14); await d.attack(`${more}${i}`, { from: 3 }); await gather(`${label}: ${kind}`); } };
    await d.cmd('kill @e[type=item]');
    await d.cmd('gamemode survival Testeur');
    await d.hold('iron_sword');
    await put('s');
    await blows('s', 'broken by hand');
    await d.cmd('gamerule doEntityDrops false');
    await put('n');
    await blows('n', 'without entity_drops');
    await d.cmd('gamerule doEntityDrops true');
    await d.cmd('gamemode creative Testeur');
    await put('c');
    for (const i of kinds.keys()) await d.attack(`c${i}`, { from: 3 });
    await gather('in creative');
    await put('k');
    for (const kind of kinds) await d.cmd(`kill @e[type=${kind}]`);
    await gather('killed');
    await d.hold('air');
  },
  /** what a player nearby is told of each kind: its spawn, its data (a furnace lit, a command and its output), its events (TNT
   * primed, a spawner's), the window of what it holds */
  async networkKinds(d) {
    for (const x of [7, 10]) {
      await d.cmd(`setblock ${x} ${Y} 3 activator_rail`);
      await d.cmd(`setblock ${x} ${Y - 1} 3 redstone_block`);
    }
    await d.stand([6.5, Y, 6.5]);
    await d.live(2);
    await d.packets();
    await d.cart('f', 4.5, Y, 3.5, '{Fuel:4s}', 'furnace_minecart');
    await d.ticks(6);
    await d.cart('t', 7.5, ON, 3.5, '{}', 'tnt_minecart');
    await d.ticks(4);
    await d.cart('c', 10.5, ON, 3.5, `{Command:"setblock 10 ${Y} 8 stone"}`, 'command_block_minecart');
    await d.ticks(10);
    // (the time is in its output: told again each second)
    await d.cmd('kill @e[type=command_block_minecart]');
    await d.cart('s', 4.5, Y, 9.5, `{Delay:2s,MinSpawnDelay:20s,MaxSpawnDelay:20s,SpawnCount:1s,SpawnData:{entity:{id:"minecraft:pig",NoAI:1b,Pos:[3.5d,${Y}.0d,12.5d]},custom_spawn_rules:{}}}`, 'spawner_minecart');
    await d.ticks(5);
    await d.cart('o', 8.5, Y, 8.5, '{CustomDisplayTile:1b,DisplayState:{Name:"minecraft:stone"},DisplayOffset:3,Items:[{Slot:2b,id:"minecraft:apple",count:5}]}', 'chest_minecart');
    await d.ticks(2);
    await d.interact('o', { stay: true });
    await d.ticks(1);
    await d.cart('h', 5.5, Y, 8.0, '{CustomName:\'"Trémie"\'}', 'hopper_minecart');
    await d.ticks(1);
    await d.interact('h', { stay: true });
    await d.ticks(1);
    await d.cmd('kill @e[type=hopper_minecart]');
    await d.ticks(2);
    await d.frozen();
  }
};
/** the carts an item places */
const KIND_ITEMS = ['chest_minecart', 'hopper_minecart', 'furnace_minecart', 'tnt_minecart', 'command_block_minecart'];

// ================================================================================================ the two servers
/** the packets a player gets of the carts, as text (`name {…}`), the entity ids and the UUIDs left out, the two forms of a
 * motion (the packet's, the in-memory client's) one */
const CART_PACKETS = ['spawn_entity', 'rel_entity_move', 'entity_move_look', 'entity_look', 'sync_entity_position', 'entity_velocity', 'set_passengers', 'entity_metadata', 'entity_destroy', 'entity_status'];
const packetRecorder = (bot, isCart) => {
  const got = [];
  /** (each cart's together, as they first came: the server goes through its entities in no order of theirs; the windows last) */
  const known = [];
  const add = (id, text) => { if (id !== undefined && !known.includes(id)) known.push(id); got.push([id === undefined ? Infinity : known.indexOf(id), text]); };
  /** (a text's fields in one order, the time in a command's output left out) */
  const words = ({ value }) => (Array.isArray(value) ? value : value.value).map((w) => (typeof w === 'object' ? plain(w) : String(w)));
  const plain = (v) => (Array.isArray(v) ? v.map(plain) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, k === 'with' ? words(v[k]) : plain(v[k])])) : typeof v === 'string' ? v.replace(/^\[\d\d:\d\d:\d\d\]/, '[time]') : v);
  // (nor what a name does under the mouse: its entity's UUID)
  bot._client.on('open_window', ({ windowId, inventoryType, windowTitle }) => {
    const { hoverEvent, insertion, ...title } = plain(windowTitle).value ?? {};
    add(undefined, `open_window ${inventoryType} ${JSON.stringify(title)}`);
  });
  bot._client.on('close_window', () => add(undefined, 'close_window'));
  for (const name of CART_PACKETS) {
    bot._client.on(name, (p) => {
      if (!isCart(p)) return;
      if (p.passengers) p = { entityId: p.entityId, passengers: p.passengers.length };
      const { entityId, entityIds, objectUUID, entityUUID, playerUUID, uuid, velocityX, velocityY, velocityZ, ...rest } = p;
      // (the metadata's order is not the game's: by index)
      if (rest.metadata) rest.metadata = [...rest.metadata].sort((a, b) => a.key - b.key).map(({ key, type, value }) => [key, type, plain(value)]);
      add(entityId ?? entityIds[0], `${name} ${JSON.stringify(rest, Object.keys(rest).length ? undefined : null)}`);
    });
  }
  return { count: () => got.length, /** the first `n` since the last time */ take: (n = got.length) => got.splice(0, n).sort(([a], [b]) => (a === b ? 0 : a - b)).map(([, text]) => text) };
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

/** what a cart (or a block: its slots) holds, from its NBT, as text; undefined for a plain cart */
const HELD = ['LootTable', 'Enabled', 'Fuel', 'PushX', 'PushZ', 'fuse', 'SuccessCount', 'Delay'];
const held = (nbt) => {
  if (!nbt) return null;
  const fields = HELD.filter((k) => nbt[k]).map((k) => `${k} ${typeof nbt[k].value === 'number' ? Number(nbt[k].value.toFixed(6)) + 0 : nbt[k].value}`);
  if (nbt.Items) fields.push(`[${(nbt.Items.value.value ?? []).map(({ Slot, id, count }) => `${Slot.value} ${id.value.replace('minecraft:', '')} ${count.value}`).join(', ')}]`);
  return fields.length ? fields.join(', ') : undefined;
};
/** the stacks on the ground, as text: how many of each item, its name */
const lying = (items) => {
  const all = new Map();
  for (const { Item: { value: { id, count, components } } } of items) {
    const name = components?.value?.['minecraft:custom_name']?.value;
    const key = `${id.value.replace('minecraft:', '')}${name ? ` ${name}` : ''}`;
    all.set(key, (all.get(key) ?? 0) + (count?.value ?? 1));
  }
  return [...all].map(([key, n]) => `${n} ${key}`).sort().join(', ');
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
  serv.on('newEntity', (e) => { if (/minecart$/.test(serv.mcData.entities[e.entityType]?.name)) carts.add(e.id); });
  let slots = [], counted = [];
  const d = {
    async sample(label, items) {
      const nbts = tracked.map(({ e }) => (e.removed || !serv.entities[e.id] ? null : nbtOf(e)));
      const k = [...nbts.map(held), ...slots.map((p) => held(stage.L.getBlockEntity(p))), ...counted.map((name) => `${Object.values(serv.entities).filter((e) => e.name === name).length} ${name}`), ...(items ? [items] : [])];
      trace.push({ t: label, s: watched.map(state), e: nbts.map(entitySample), ...(packets ? { p: packets.take() } : {}), ...(k.some((v) => v) ? { k } : {}) });
    },
    cmd: async (c) => { const r = await cmd(c); if (r?.error && !/^(commands|argument\.entity\.notfound)\./.test(r.error)) errors.push(`${c}: ${r.error}`); await sleep(0); },
    async watch(list) { watched = list; await d.sample('start'); },
    async ticks(n) { for (let i = 0; i < n; i++) { await tick(); if (packets) await sleep(10); await d.sample(trace.length); there(tracked, trace.at(-1)); } },
    async track(tag) { const e = tagged(tag); assert.ok(e, `${name}: ${tag} is there`); tracked.push({ tag, e }); await d.sample(`track ${tag}`); },
    /** the slots of container blocks, from now on in each sample; how many entities of some types there are */
    async slots(list) { slots = list.map((p) => new Vec3(...p)); },
    async count(...names) { counted = names; },
    items: (label) => d.sample(label, lying(Object.values(serv.entities).filter((e) => e.name === 'item').map(nbtOf))),
    async cart(tag, x, y, z, nbt = '{}', kind = 'minecart') { await d.cmd(`summon ${kind} ${x.toFixed(4)} ${y} ${z.toFixed(4)} {Tags:["${tag}"]${nbt.length > 2 ? `,${nbt.slice(1)}` : '}'}`); await d.track(tag, kind); },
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
    async fill(p, item, count = 1) {
      const pos = new Vec3(...p);
      const be = await serv.containers.entityAt(player.world, pos, stage.S.name(stage.L.getBlockState(pos)));
      serv.containers.writeSlots(be, [new serv.PrismarineItem(serv.mcData.itemsByName[item].id, count)]);
    },
    /** a right click on a cart, from a place, an item in hand */
    async interact(tag, { item, from, stay }) {
      const { e } = tracked.find((t) => t.tag === tag);
      if (item) player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 5));
      player.heldItemSlot = 0;
      if (!stay) await player.teleport(new Vec3(...from));
      await sleep(20);
      bot._client.write('use_entity', { target: e.id, mouse: 0, hand: 0, sneaking: false });
      await sleep(30);
      await d.sample(`interact ${tag}`);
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
    async attack(tag, { stay, look, sprint, from = 1.5 } = {}) {
      const { e } = tracked.find((t) => t.tag === tag);
      if (!stay) await player.teleport(new Vec3(e.position.x, e.position.y, e.position.z - from));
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
  let kinds = new Map();
  bot._client.on('spawn_entity', (p) => { const { name } = registry.entities[p.type]; if (/minecart$/.test(name)) { carts.add(p.entityId); kinds.set(name, p.entityId); } });
  let slots = [], counted = [];
  const tracked = [], trace = [], there = stillThere(name);
  const nbtOf = async (selector) => {
    const out = await run(`data get entity ${selector}`);
    const at = out.indexOf('{');
    return at < 0 ? undefined : snbt.parse(out.slice(at)).value;
  };
  /** the cart the bot's client has at a place, once it has it (a look sent first, as a client's after a teleport: the
   * server sends the chunks and entities around a player when it moves) */
  const cartSeen = async (x, y, z, kind = 'minecart') => {
    await sleep(100);
    actions.look(0, 0);
    const find = () => Object.values(bot.entities).find((e) => e.name === kind && e.position.distanceTo(new Vec3(x, y, z)) < 0.5);
    await until(`the cart at ${x} ${y} ${z} seen`, find, 20000);
    return find();
  };
  /** the game running: the start of a tick */
  const nextTick = async () => { const before = await gameTime(); await until('a new tick', async () => (await gameTime()) > before); };
  const sampleNow = async (label, items) => {
    const s = [], e = [], k = [];
    for (const t of tracked) {
      if (t.player) { const nbt = await nbtOf('Testeur'); e.push(nbt.Pos.value.value.map(Number)); k.push(undefined); continue; }
      const nbt = await nbtOf(t.selector);
      e.push(entitySample(nbt));
      k.push(held(nbt));
    }
    for (const p of watched) s.push(await readState(p));
    for (const p of slots) { const out = await run(`data get block ${p.join(' ')}`); k.push(held(snbt.parse(out.slice(out.indexOf('{'))).value)); }
    for (const name of counted) k.push(`${Number(/count: (\d+)/.exec(await run(`execute if entity @e[type=${name}]`))?.[1] ?? 0)} ${name}`);
    if (items) k.push(items);
    return { t: label, s, e, ...(k.some((v) => v) ? { k } : {}) };
  };
  const d = {
    /** (while the game runs: all of it read within one tick) */
    async sample(label, items) {
      for (let tries = 0; ; tries++) {
        const before = await gameTime(), sample = await sampleNow(label, items);
        // (the tick's packets arrive with it)
        let sent = 0;
        if (packets) { await sleep(20); sent = packets.count(); }
        if (!live || (await gameTime()) === before) {
          // (what is done between two ticks is done within one)
          if (live && typeof label !== 'number' && label !== 'live') assert.equal(before, now, `${name}: ${label} within its tick`);
          now = before;
          if (packets) sample.p = packets.take(sent);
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
    async track(tag, kind) { tracked.push({ tag, kind, selector: `@e[tag=${tag},limit=1]` }); await d.sample(`track ${tag}`); },
    async slots(list) { slots = list; },
    async count(...names) { counted = names; },
    async items(label) {
      const all = [];
      for (;;) {
        await run('tag @e[type=item,tag=!read,limit=1] add reading');
        const nbt = await nbtOf('@e[tag=reading,limit=1]');
        if (!nbt) break;
        all.push(nbt);
        await run('tag @e[tag=reading] add read');
        await run('tag @e[tag=reading] remove reading');
      }
      await d.sample(label, lying(all));
    },
    async cart(tag, x, y, z, nbt = '{}', kind = 'minecart') { await d.cmd(`summon ${kind} ${x.toFixed(4)} ${y} ${z.toFixed(4)} {Tags:["${tag}"]${nbt.length > 2 ? `,${nbt.slice(1)}` : '}'}`); await d.track(tag, kind); },
    async mob(tag, type, x, y, z) { await d.cmd(`summon ${type} ${x} ${y.toFixed(1)} ${z} {NoAI:1b,Tags:["${tag}"]}`); await d.track(tag); },
    async trackNew(tag, type, at) { await d.cmd(`tag @e[type=${type},x=${at[0]},y=${at[1]},z=${at[2]},limit=1,sort=nearest] add ${tag}`); await d.track(tag, type); },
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
    async fill(p, item, count = 1) { await d.cmd(`item replace block ${p.join(' ')} container.0 with ${item} ${count}`); },
    async interact(tag, { item, from, stay }) {
      const { selector, kind } = tracked.find((t) => t.tag === tag);
      let target = { id: kinds.get(kind) };
      if (item) await d.cmd(`item replace entity Testeur hotbar.0 with ${item} 5`);
      if (!stay) {
        const { Pos } = await nbtOf(selector);
        await run(`tp Testeur ${from.join(' ')}`);
        target = await cartSeen(...Pos.value.value, kind);
      }
      bot._client.write('use_entity', { target: target.id, mouse: 0, hand: 0, sneaking: false });
      await sleep(stay ? 30 : 150);
      await d.sample(`interact ${tag}`);
    },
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
        await nextTick();
      }
      bot._client.write('use_entity', { target: target.id, mouse: 0, hand: 0, sneaking: false });
      await until('the player got on', async () => (await nbtOf(selector)).Pos && /has the following/.test(await run('data get entity Testeur RootVehicle.Entity.id')), 3000);
      await d.sample('mount');
    },
    async attack(tag, { stay, look, sprint, from = 1.5 } = {}) {
      const { selector, kind } = tracked.find((t) => t.tag === tag);
      const { Pos } = await nbtOf(selector);
      const [x, y, z] = Pos.value.value;
      if (!stay) await run(`tp Testeur ${x} ${y} ${z - from}`);
      const target = stay ? { id: [...carts].at(-1) } : await cartSeen(x, y, z, kind);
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
    async live(rate = 5) { live = true; await run(`tick rate ${rate}`); await run('tick unfreeze'); await sleep(500); await nextTick(); await d.sample('live'); },
    async frozen() { live = false; await run('tick freeze'); await run('tick rate 20'); }
  };
  return { d, trace: () => trace, stop };
}

// ------------------------------------------------------------------------------------------------ the traces' file
/** kept small: each sample only what changed since the one before — [label, [[block, state]…], [[entity, its numbers | null]…]] */
const packTrace = (trace) => {
  const palette = [], index = new Map();
  const named = (s) => { if (!index.has(s)) { index.set(s, palette.length); palette.push(s); } return index.get(s); };
  let ps = [], pe = [], pk = [];
  const samples = trace.map(({ t, s, e, p, k = [] }) => {
    const ds = s.map(named).flatMap((v, i) => (ps[i] === v ? [] : [[i, v]]));
    const de = e.flatMap((v, i) => (JSON.stringify(pe[i]) === JSON.stringify(v) ? [] : [[i, v]]));
    ps = s.map(named);
    pe = e;
    // (what is held, null for nothing)
    const now = k.map((v) => v ?? null), dk = Array.from({ length: Math.max(now.length, pk.length) }, (_, i) => i).flatMap((i) => ((pk[i] ?? null) === (now[i] ?? null) ? [] : [[i, now[i] ?? null]]));
    pk = now;
    return [t, ds, de, ...(p || dk.length ? [p ?? 0] : []), ...(dk.length ? [dk] : [])];
  });
  return { palette, samples };
};
const unpackTrace = ({ palette, samples }) => {
  let s = [], e = [], k = [];
  return samples.map(([t, ds, de, p, dk = []]) => {
    s = [...s];
    e = [...e];
    for (const [i, v] of ds) s[i] = palette[v];
    for (const [i, v] of de) e[i] = v;
    k = [...k];
    for (const [i, v] of dk) k[i] = v;
    return { t, s, e, k, ...(p ? { p } : {}) };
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
    for (let j = 0; j < Math.max(b.k.length, a.k?.length ?? 0); j++) if ((a.k?.[j] ?? null) !== (b.k[j] ?? null)) return `sample ${i} (${a.t}), what ${j} holds: ${a.k?.[j]}\n    vanilla: ${b.k[j]}`;
    if (b.p && JSON.stringify(a.p) !== JSON.stringify(b.p)) return `sample ${i} (${a.t}), the packets of the tick: ${a.p.join(', ')}\n    vanilla: ${b.p.join(', ')}`;
  }
  return '';
};

// ================================================================================================ what a trace does not show
/** a world opened again, no tick before the check's own */
const openAgain = async (world, options = {}) => {
  const again = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12, ...options }, (serv) => serv.stopTickInterval());
  // (its client answers the teleports)
  playerActions(again.bot, Vec3);
  const { serv, player } = again;
  return { ...again, tick: async () => { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); }, cmd: (c) => serv.commands.use(c, { player }, true) };
};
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
  const reopen = async () => { stage = { ...stage, ...await openAgain(world) }; };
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

  // ---- saved on what is not ridden here (a world of the game's left on a camel, in a boat with a chest): nowhere else in the
  // world's data than the player's, it is put with its chunk's entities, once, whole, and stays there; so is a cart left far
  // behind (clients before r22 kept what a player was once saved on), the player where they were
  const nbt = req('prismarine-nbt');
  const Anvil = createRequire(req.resolve('flying-squid/package.json'))('prismarine-provider-anvil').Anvil('1.21.4');
  const file = path.join(world, 'playerdata', `${player.uuid}.dat`);
  const readPlayer = async () => (await nbt.parse(fs.readFileSync(file))).parsed;
  // (the player's own save as it leaves: written after the server has stopped)
  const leave = async () => { await stage.serv.saveEverything(); await stage.stop(); await sleep(400); };
  const string = (value) => ({ type: 'string', value }), compound = (value) => ({ type: 'compound', value });
  const saddle = compound({ id: string('minecraft:saddle'), count: { type: 'int', value: 1 } });
  await leave();
  for (const [n, vehicle] of [[1, { id: string('minecraft:camel'), CustomName: string('"Ficelle"'), SaddleItem: saddle }], [2, { id: string('minecraft:oak_chest_boat'), Items: { type: 'list', value: { type: 'compound', value: [{ Slot: { type: 'byte', value: 3 }, ...saddle.value }] } } }], [3, { id: string('minecraft:minecart') }]]) {
    const data = await readPlayer();
    const UUID = { type: 'intArray', value: [11, 22, 33, n] };
    const here = data.value.Pos.value.value, far = n === 3 ? 90 : 0;
    Object.assign(vehicle, { Pos: { type: 'list', value: { type: 'double', value: [here[0] + far, here[1], here[2] + far] } }, UUID });
    data.value.RootVehicle = compound({ Attach: UUID, Entity: compound(vehicle) });
    fs.writeFileSync(file, zlib.gzipSync(nbt.writeUncompressed(data)));
    const [x, , z] = vehicle.Pos.value.value.map((v) => Math.floor(v / 16));
    for (const time of ['first', 'second']) {
      await reopen();
      const { player: rider } = stage, dir = stage.serv.entitiesDirOf(rider.world);
      await until('the vehicle out of the player\'s data', () => !rider.savedRootVehicle);
      assert.ok(!rider.vehicle && rider.position.distanceTo(new Vec3(...here)) < 1, `not on it, where they were (${rider.position})`);
      await go(5);
      await leave();
      assert.ok(!(await readPlayer()).value.RootVehicle, 'the player rides nothing');
      const found = ((await new Anvil(dir).loadRaw(x, z))?.value?.Entities?.value?.value ?? []).filter((e) => e.id.value === vehicle.id.value);
      assert.equal(found.length, 1, `${vehicle.id.value} in the world's entities once, the ${time} time`);
      for (const [key, value] of Object.entries(vehicle)) if (key !== 'Pos') assert.deepEqual(found[0][key], value, `its ${key} as it was`);
    }
  }
}

/** The carts that hold something, Space Squid alone: each saved and read back as it was; the window of a chest's; its loot;
 * what sets TNT off; a command edited; a mineshaft's */
async function extrasKinds() {
  const world = path.join(scratch, 'kinds');
  const loot = { pools: [{ rolls: 3, entries: [{ type: 'minecraft:item', name: 'minecraft:emerald', functions: [{ function: 'minecraft:set_count', count: 5 }] }] }] };
  const options = { lootTables: { 'test/cart': loot } };
  let { serv, bot, player, cmd, tick, stop } = await squidStage(h, world, options);
  const at = (x, y, z) => new Vec3(x, y, z);
  const carts = () => [...serv.vehicles.all];
  const summon = async (kind, nbt, x, y, z) => { const before = new Set(carts()); await cmd(`summon ${kind} ${x.toFixed(2)} ${y.toFixed(4)} ${z.toFixed(2)} ${nbt}`); return carts().find((c) => !before.has(c)); };
  const go = async (n = 1) => { for (let i = 0; i < n; i++) await tick(); };
  const use = async (c) => { bot._client.write('use_entity', { target: c.id, mouse: 0, hand: 0, sneaking: false }); await sleep(30); };
  const heldBy = (c) => held(serv.entityToNbt(c));

  // ---- each left with the world and read again (nobody near the spawner: it stays as it is)
  const KEPT = {
    chest_minecart: '{Items:[{Slot:4b,id:"minecraft:iron_sword",count:1,components:{"minecraft:custom_name":\'"Lame"\',"minecraft:damage":12}},{Slot:26b,id:"minecraft:stone",count:33}]}',
    hopper_minecart: '{Enabled:0b,Items:[{Slot:4b,id:"minecraft:dirt",count:2}]}',
    furnace_minecart: '{Fuel:7200s,PushX:0.5d,PushZ:-0.25d}',
    tnt_minecart: '{fuse:900,explosion_power:2.5f,explosion_speed_factor:3.0f}',
    command_block_minecart: '{Command:"say été",SuccessCount:3,TrackOutput:1b,LastOutput:\'{"text":"fait"}\'}',
    spawner_minecart: '{Delay:77s,MinSpawnDelay:10s,MaxSpawnDelay:20s,SpawnCount:4s,MaxNearbyEntities:6s,RequiredPlayerRange:2s,SpawnPotentials:[{weight:2,data:{entity:{id:"minecraft:cave_spider"}}}],SpawnData:{entity:{id:"minecraft:pig",Health:3.0f}}}'
  };
  const read = (c) => { const { UUID, Pos, Motion, FallDistance, OnGround, HasTicked, ...rest } = serv.entityToNbt(c); return rest; };
  const saved = {};
  for (const [i, [kind, nbt]] of Object.entries(KEPT).entries()) {
    const c = await summon(kind, nbt, 10.5 + i * 2, Y, 20.5);
    for (const [name, tag] of Object.entries(snbt.parse(nbt).value)) if (name !== 'SpawnData') assert.deepEqual(read(c)[name], tag, `${kind}: ${name} as summoned`);
    saved[kind] = read(c);
  }
  await cmd(`summon chest_minecart 10.5 ${Y}.0 24.5 {LootTable:"minecraft:test/cart",LootTableSeed:42L}`);
  await player.teleport(at(10.5, Y, 22.5));
  await sleep(50);
  await serv.saveEverything();
  await stop();
  ({ serv, bot, player, cmd, tick, stop } = await openAgain(world, options));
  await player.teleport(at(10.5, Y, 22.5));
  await until('the carts back', () => carts().length === Object.keys(KEPT).length + 1);
  for (const c of carts().filter((c) => c.position.z < 22)) assert.deepEqual(read(c), saved[c.vehicleKind], `${c.vehicleKind} read again as it was`);
  process.stderr.write('kinds: each saved with the world and read again\n');

  // ---- a loot table rolled as it is opened, whoever opens it; its window: what a player takes out, what comes in, the reach
  const unopened = carts().find((c) => c.loot);
  assert.match(heldBy(unopened), /LootTable minecraft:test\/cart/, 'its loot not rolled before');
  await use(unopened);
  await until('its window', () => bot.currentWindow);
  const inside = (c) => c.slots.filter(Boolean).reduce((n, i) => n + i.count, 0);
  assert.equal(inside(unopened), 15, `its loot (${heldBy(unopened)})`);
  assert.ok(!serv.entityToNbt(unopened).LootTable, 'its loot table gone');
  const slot = unopened.slots.findIndex(Boolean);
  const { count } = unopened.slots[slot];
  await bot.clickWindow(slot, 0, 0);
  await until('taken', () => inside(unopened) === 15 - count);
  await bot.clickWindow(27, 0, 0);
  await until('in the inventory', () => player.inventory.slots[9]?.name === 'emerald' && player.inventory.slots[9].count === count);
  await cmd(`setblock 10 ${Y + 1} 24 hopper[facing=down]`);
  serv.containers.writeSlots(await serv.containers.entityAt(player.world, at(10, Y + 1, 24), 'hopper'), [new serv.PrismarineItem(serv.mcData.itemsByName.apple.id, 1)]);
  await go(12);
  await until('what a hopper put in it seen in the window', () => bot.currentWindow.slots.slice(0, 27).some((i) => i?.name === 'apple'));
  await player.teleport(at(10.5, Y, 36.5));
  await go(1);
  await until('closed out of reach', () => !bot.currentWindow && !player.customWindow);
  // (killed while it is open: what it held is on the ground, no longer in the window)
  await player.teleport(at(10.5, Y, 22.5));
  await sleep(50);
  await use(unopened);
  await until('its window again', () => bot.currentWindow);
  const left = inside(unopened);
  unopened.kill();
  await bot.clickWindow(unopened.slots.length - 1, 0, 0).catch(() => {});
  await sleep(30);
  const around = () => Object.values(serv.entities).filter((e) => e.name === 'item' && e.position.distanceTo(at(10.5, Y, 24.5)) < 3).reduce((n, e) => n + e.item.count, 0);
  assert.equal(around(), left, 'all of it falls out, once');
  assert.ok(!player.customWindow.slots.slice(0, 27).some(Boolean), 'its window empty');
  await go(1);
  await until('closed', () => !player.customWindow);
  // (a hopper takes from one nobody opened)
  const other = await summon('chest_minecart', '{NoGravity:1b,LootTable:"minecraft:test/cart"}', 20.5, Y + 1, 30.5);
  await cmd(`setblock 20 ${Y} 30 hopper`);
  await go(9);
  assert.equal(inside(other), 13, `a hopper under it: two of its 15 items (${heldBy(other)})`);
  process.stderr.write('kinds: a loot table, a window, what falls out\n');

  // ---- TNT: fire and explosions prime it for less than 2 s, a burning projectile sets it off
  const lit = await summon('tnt_minecart', '{}', 5.5, Y, 60.5);
  await serv.hurt(lit, 1, { cause: 'lava' });
  assert.ok(!lit.removed && lit.fuse >= 0 && lit.fuse < 40, `lava primes it (${lit.fuse})`);
  lit.kill();
  const told = [];
  bot._client.on('explosion', (p) => told.push(p));
  await player.teleport(at(5.5, Y, 50.5));
  const shot = await summon('tnt_minecart', '{}', 5.5, Y, 66.5);
  await serv.hurt(shot, 1, { cause: 'arrow', projectile: { velocity: at(20, 0, 0), burning: false } });
  assert.ok(!shot.removed && shot.fuse < 0, 'an arrow does nothing');
  await serv.hurt(shot, 1, { cause: 'arrow', projectile: { velocity: at(20, 0, 0), burning: true } });
  assert.ok(shot.removed, 'a burning one sets it off');
  await until('its explosion told', () => told.length === 1);

  // ---- a command edited by an operator in creative, by nobody else
  const block = await summon('command_block_minecart', '{}', 8.5, Y, 50.5);
  const edit = async (command) => { bot._client.write('update_command_block_minecart', { entityId: block.id, command, track_output: true }); await sleep(30); return block.command; };
  assert.equal(await edit('say a'), 'say a', 'an operator edits it');
  player.setGameMode(0);
  assert.equal(await edit('say b'), 'say a', 'not in survival');
  player.setGameMode(1);
  player.op = false;
  assert.equal(await edit('say b'), 'say a', 'nor another player');
  player.op = true;
  // (its command as itself: @s is the cart)
  await edit('kill @s');
  await cmd(`setblock 8 ${Y - 1} 50 redstone_block`);
  await cmd(`setblock 8 ${Y} 50 activator_rail`);
  await go(6);
  assert.ok(block.removed, 'its command is run by the cart');
  await stop();
  process.stderr.write('kinds: TNT set off, a command edited and run\n');

  // ---- a mineshaft's chest minecart where the vanilla 1.21.4 server has it for that seed, with its loot's seed; put in the
  // world the first time its chunk is used, not again once it is taken away, though a chunk nobody touched is made again
  const pack = { name: 'vanilla.zip', data: new Uint8Array(fs.readFileSync(path.join(tree, 'generated/mc-worldgen-data.zip'))) };
  const generate = h.req('flying-squid/dist/lib/worldGenerations/noise')({ version: '1.21.4', seed: '12345', zipBuffers: [pack], workers: 0 });
  const { generatedEntities } = await generate(-2, 5);
  const [made] = generatedEntities;
  assert.deepEqual([generatedEntities.length, made.id.value, made.Pos.value.value, made.LootTable.value, made.LootTableSeed.value], [1, 'minecraft:chest_minecart', [-28.5, 37.5, 84.5], 'minecraft:chests/abandoned_mineshaft', [-1097710159, 1433010549]], 'as the game puts it');
  const shaft = path.join(scratch, 'mineshaft');
  const open = async () => {
    const s = await h.start(shaft, { gameMode: 3 }, (srv) => {
      srv.stopTickInterval();
      srv.on('chunkInUse', (w, x, z) => { if (x === 0 && z === 0) w.getLoadedColumn(x, z).generatedEntities = [{ ...made, Pos: { type: 'list', value: { type: 'double', value: [3.5, -59.5, 4.5] } } }]; });
    });
    await s.player.teleport(at(3.5, -58, 6.5));
    await until('the chunk there', () => s.player.loadedChunks['0,0']);
    await sleep(300);
    return s;
  };
  let there = await open();
  const again = async () => { await there.serv.saveEverything(); await there.stop(); there = await open(); return [...there.serv.vehicles.all]; };
  const [first] = there.serv.vehicles.all;
  assert.ok(first?.loot, 'its cart there, unopened');
  const [cart, ...more] = await again();
  assert.ok(cart?.uuid === first.uuid && cart.loot && !more.length, 'the same one, once');
  cart.kill();
  assert.deepEqual(await again(), [], 'taken away, it does not come back');
  // (its chunk's record says so, though empty: tools/minecraft/WorldImportTerrain.java leaves the game's own out)
  const dir = there.serv.entitiesDirOf(there.player.world);
  await there.stop();
  const record = (await new (createRequire(h.req.resolve('flying-squid/package.json'))('prismarine-provider-anvil').Anvil('1.21.4'))(dir).loadRaw(0, 0)).value;
  assert.deepEqual([record.Entities.value.value.length, record.flyingsquidGenerated?.value], [0, 1], 'the record of a chunk with its generator\'s entities');
  process.stderr.write('kinds: a mineshaft\'s cart, once\n');

  // ---- a world open to LAN: a cart sent after the player who was beside it and has gone to another world is shown to them there
  const lan = await h.start(path.join(scratch, 'lan'), { gameMode: 1, 'max-players': 2, 'view-distance': 2 });
  await lan.join('Invite');
  const { nether } = lan.serv.worlds;
  const sent = lan.serv.vehicles.spawn('minecart', lan.player.world, lan.player.position.offset(1, 0, 0));
  await until('the cart shown to its maker', () => lan.bot.entities[sent.id]);
  void lan.player.changeWorld(nether, { dimension: nether.dimensionId, position: at(8.5, 70, 8.5) });
  await until('the player in the Nether', () => lan.player.world === nether && lan.player.position.y === 70);
  await sleep(300);
  await useCommand(lan.serv, lan.player, `tp ${sent.uuid} ${lan.player.username}`);
  assert.ok(sent.world === nether, 'the cart in the Nether');
  await until('the cart shown to the player there', () => lan.bot.entities[sent.id]?.name === 'minecart');
  await lan.stop();
}

/** the version's own names and forms of what the checks below summon */
const idOf = (serv, kind) => {
  const { version } = serv.mcData;
  const old = { chest: 'MinecartChest', hopper: 'MinecartHopper', furnace: 'MinecartFurnace', tnt: 'MinecartTNT', command_block: 'MinecartCommandBlock', spawner: 'MinecartSpawner' };
  return version['<']('1.11') ? old[kind] : kind === 'command_block' && version['<']('1.13') ? 'commandblock_minecart' : `${kind}_minecart`;
};
/** What a cart holds is never lost nor doubled (the review of 2026-12-23): the save made as the game goes (world.js
 * saveTogether), what a page closed without leaving the world has then; a value out of its type's range in a /summon, which
 * stopped every later save of its region; a click in a window; an item this version does not know; the worlds whose entities
 * are in their chunks (before 1.17) */
async function saves() {
  let last;
  const newItem = (serv, name, count) => new serv.PrismarineItem(serv.mcData.itemsByName[name].id, count);
  const open = async (folder, version, options = {}) => {
    const world = await h.start(folder, { gameMode: 0, version, 'view-distance': 2, 'simulation-distance': 12, savingInterval: undefined, ...options }, (serv) => serv.stopTickInterval());
    last = world;
    const { serv, bot, player } = world;
    if (serv.mcData.version['>=']('1.21.2')) playerActions(bot, Vec3);
    const warned = [];
    serv.warn = (m) => warned.push(String(m));
    const carts = () => [...serv.vehicles.all].sort((a, b) => a.position.x - b.position.x);
    return {
      ...world, warned, carts,
      item: (name, count) => newItem(serv, name, count),
      tick: async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } },
      set: (x, y, z, name) => { const b = serv.mcData.blocksByName[name]; return serv.setBlock(player.world, new Vec3(x, y, z), serv.supportFeature('theFlattening') ? b.defaultState : b.id << 4); },
      async summon(kind, x, y, z, nbt = '{}') {
        const before = new Set(serv.vehicles.all);
        await useCommand(serv, player, `summon ${idOf(serv, kind)} ${x} ${y} ${z} ${nbt}`);
        return [...serv.vehicles.all].find((c) => !before.has(c));
      },
      async fill(x, y, z, block, items) { serv.containers.writeSlots(await serv.containers.entityAt(player.world, new Vec3(x, y, z), block), items); player.world.saveAt(new Vec3(x, y, z)); },
      async openCart(cart) {
        bot._client.write('use_entity', { target: cart.id, mouse: 0, hand: 0, sneaking: false, x: 0, y: 0, z: 0 });
        await until('the cart\'s window', () => player.customWindow && bot.currentWindow);
      },
      /** how many of each item there are: the player's, the carts', the containers', on the ground */
      sums() {
        const n = {};
        const add = (item) => { if (item) n[item.name] = (n[item.name] ?? 0) + item.count; };
        player.inventory.slots.forEach(add);
        for (const c of serv.vehicles.all) c.slots?.forEach(add);
        for (const { column } of player.world.getColumns()) for (const be of Object.values(column.blockEntities ?? {})) if (be?.Items) serv.containers.readSlots(be, 27).forEach(add);
        for (const e of Object.values(serv.entities)) if (/^item$/i.test(e.name) && e.item) add(e.item);
        return n;
      }
    };
  };
  const at = (x, y, z) => new Vec3(x, y, z);
  /** a stone floor under y, the player on it beside the carts */
  const y = Y;
  const stand = async (w) => {
    for (let x = 0; x <= 15; x++) for (let z = 0; z <= 15; z++) await w.set(x, y - 1, z, 'stone');
    await w.player.teleport(at(4.5, y, 6.5));
    await sleep(300);
  };

  const failures = [];
  const part = async (name, run) => {
    try { await run(); } catch (e) { failures.push(`${name}: ${e.message}`); await last?.stop().catch(() => {}); return; }
    process.stderr.write(`saves: ${name}\n`);
  };

  // ---- a page closed as it is (its files as they are then), its world opened again: what went from the inventory to a cart, from a
  // chest to a hopper's cart, from the ground to one, from a cart to a hopper, in one place each
  for (const version of ['1.21.4', '1.16.5']) await part(`${version}, a page closed without leaving the world loses and doubles nothing`, async () => {
    const folder = path.join(scratch, `crash-${version}`), left = `${folder}-left`;
    const w = await open(folder, version);
    const { serv, bot, player } = w;
    await stand(w);
    player.inventory.updateSlot(9, w.item('diamond', 64));
    const chest = await w.summon('chest', 4.5, y, 4.5);
    const fromChest = await w.summon('hopper', 7.5, y, 4.5);
    await w.set(7, y + 1, 4, 'chest');
    await w.fill(7, y + 1, 4, 'chest', [w.item('emerald', 64)]);
    await w.summon('hopper', 1.5, y, 4.5);
    await w.set(10, y, 4, 'hopper');
    const over = await w.summon('chest', 10.5, y + 1, 4.5, '{NoGravity:1b}');
    over.slots[3] = w.item('gold_ingot', 20);
    await serv.saveEverything();
    await w.openCart(chest);
    await bot.clickWindow(27, 0, 1);
    await until('the diamonds in the cart', () => chest.slots.some((i) => i?.name === 'diamond') && !player.inventory.slots[9]);
    serv.vehicles.dropAt([...serv.vehicles.all].find((c) => c.position.x === 1.5), w.item('apple', 5));
    await w.tick(40);
    const there = w.sums();
    assert.deepEqual({ ...there, 'in the hopper cart': fromChest.slots[0]?.count }, { diamond: 64, emerald: 64, gold_ingot: 20, apple: 5, 'in the hopper cart': 40 }); // what there is before
    await sleep(3000);
    fs.cpSync(folder, left, { recursive: true });
    await w.stop();
    const again = await open(left, version);
    await until(`${version}: the carts back`, () => again.carts().length === 4);
    assert.deepEqual(again.sums(), there, `${version}: what a page closed without leaving the world kept`);
    await again.stop();
  });

  // ---- the same while a player keeps moving stacks from its inventory to a cart and back, hoppers and hoppers' carts run and
  // chunks are saved all along: what the players, the carts and the chests are saved as is of one moment, whenever it stops
  await part('what the players, the carts and the chests hold saved at the same moment', async () => {
    const folder = path.join(scratch, 'moment');
    const w = await open(folder, '1.21.4');
    const { serv, bot, player } = w;
    await stand(w);
    for (const x of [1, 3]) {
      await w.set(x, y + 1, 2, 'chest');
      await w.fill(x, y + 1, 2, 'chest', new Array(27).fill(null).map(() => w.item('emerald', 64)));
      await w.summon('hopper', x + 0.5, y, 2.5);
      await w.set(x + 8, y, 2, 'hopper');
      const over = await w.summon('chest', x + 8.5, y + 1, 2.5, '{NoGravity:1b}');
      for (let i = 0; i < 27; i++) over.slots[i] = w.item('emerald', 64);
    }
    const cart = await w.summon('chest', 4.5, y, 5.5);
    for (let i = 9; i < 36; i++) player.inventory.updateSlot(i, w.item('diamond', 64));
    await w.openCart(cart);
    const there = w.sums();
    await serv.saveEverything();
    let on = true;
    const busy = (async () => {
      for (let i = 0; on; i++) {
        await w.tick();
        for (const x of [-14, 2, 18]) for (const z of [-14, 2, 18]) player.world.saveAt(at(x, y, z));
        bot._client.write('window_click', { windowId: player.windowId, slot: i % 54 < 27 ? 27 + i % 27 : i % 27, mouseButton: 0, mode: 1, stateId: -1, changedSlots: [], cursorItem: undefined });
        await sleep(5);
      }
    })();
    const copies = [];
    for (let i = 0; i < 6; i++) {
      // (between two saves: what is read is all of the last one)
      await new Promise((resolve) => player.world.once('doneSaving', resolve));
      await sleep(350);
      copies.push(`${folder}-${i}`);
      fs.cpSync(folder, copies[i], { recursive: true });
    }
    on = false;
    await busy;
    assert.deepEqual(w.sums(), there, 'nothing lost while it was played');
    await w.stop();
    for (const copy of copies) {
      const again = await open(copy, '1.21.4');
      await until('the carts back', () => again.carts().length === 5);
      assert.deepEqual(again.sums(), there, 'what a page closed without leaving the world kept');
      await again.stop();
    }
  });

  // ---- a cart gone as a click in its window comes, before the server's next tick closes it: a stack put in it was lost with it
  // (ServerGamePacketListenerImpl.handleContainerClick: containerMenu.stillValid)
  await part('a click in the window of a cart that has just gone moves nothing', async () => {
    const w = await open(path.join(scratch, 'gone'), '1.21.4', { savingInterval: false });
    const { serv, bot, player } = w;
    await stand(w);
    for (const [kind, size] of [['chest', 27], ['hopper', 5]]) for (const [how, slot, mode] of [['a shift-click', size, 1], ['the stack on the cursor', 2, 0]]) for (const goes of ['broken', 'removed']) {
      const cart = await w.summon(kind, 4.5, y, 4.5);
      cart.slots[1] = w.item('emerald', 5);
      player.inventory.updateSlot(9, w.item('diamond', 64));
      await w.openCart(cart);
      const window = player.customWindow;
      const click = (slot, mode) => bot._client.write('window_click', { windowId: player.windowId, slot, mouseButton: 0, mode, stateId: -1, changedSlots: [], cursorItem: undefined });
      if (mode === 0) {
        click(size, 0);
        await until('the stack on the cursor', () => window.selectedItem);
      }
      if (goes === 'broken') cart.kill();
      else serv.vehicles.remove(cart);
      click(slot, mode);
      await sleep(30);
      await w.tick(2);
      const { diamond, emerald } = w.sums();
      assert.deepEqual([diamond, emerald, player.customWindow], [64, 5, undefined], `${how}, a ${kind}'s cart ${goes}: all there, its window closed`);
      for (const e of Object.values(serv.entities)) if (e.name === 'item') e.destroy();
      for (let i = 9; i < 45; i++) player.inventory.updateSlot(i, null);
    }
    await w.stop();
  });

  // ---- a value out of its type's range: read as the vanilla 1.21.4 server does (its /data get after the same /summon), and
  // the others saved with it
  const RANGES = [
    ['furnace', '{Fuel:100000}', { Fuel: -31072 }], ['furnace', '{Fuel:3000000000d}', { Fuel: -1 }], ['furnace', '{Fuel:-1.5f}', { Fuel: -2 }], ['furnace', '{Fuel:100000L}', { Fuel: -31072 }], ['furnace', '{Fuel:"5"}', { Fuel: 0 }],
    ['tnt', '{fuse:3000000000d}', { fuse: 2147483647 }], ['tnt', '{fuse:5000000000L}', { fuse: 705032704 }], ['tnt', '{fuse:-7.5d,explosion_power:300,Fire:70000.9d}', { fuse: -8, explosion_power: 128, Fire: 4464 }],
    ['chest', '{Fire:100000,Invulnerable:256}', { Fire: -31072, Invulnerable: 0 }],
    ['spawner', '{Delay:100000}', { Delay: -31072, MinSpawnDelay: 200, SpawnCount: 4 }], ['spawner', '{MinSpawnDelay:50000,MaxSpawnDelay:60000}', { MinSpawnDelay: -15536, MaxSpawnDelay: -5536, SpawnCount: 0 }],
    ['spawner', '{MaxNearbyEntities:70000,RequiredPlayerRange:-1d,SpawnRange:3000000000d}', { MaxNearbyEntities: 4464, RequiredPlayerRange: -1, SpawnRange: -1 }], ['spawner', '{RequiredPlayerRange:2s,SpawnCount:5}', { RequiredPlayerRange: 16, SpawnCount: 4 }],
    ['command_block', '{SuccessCount:3000000000d,TrackOutput:256,Command:3}', { SuccessCount: 2147483647, TrackOutput: 1, Command: '' }],
    ['chest', '{LootTable:"minecraft:nope",LootTableSeed:3.7d}', { LootTableSeed: [0, 3] }],
    // (written with a suffix that cannot hold it: a text for the game; whatever Space Squid keeps of it, the others are saved)
    ['furnace', '{Fuel:12s,Other:100000s}', { Fuel: 12 }]
  ];
  await part('a value out of range read as the game does, the saves after it whole', async () => {
    const folder = path.join(scratch, 'ranges');
    let w = await open(folder, '1.21.4', { savingInterval: false });
    await stand(w);
    await w.summon('chest', 1.5, y, 9.5, '{Items:[{Slot:0b,id:"minecraft:diamond",count:64}]}');
    await w.serv.saveEverything();
    for (const [i, [kind, nbt]] of RANGES.entries()) await w.summon(kind, 2 + i * 0.5, y, 4.5, nbt);
    const read = (c, names) => Object.fromEntries(names.map((n) => [n, w.serv.entityToNbt(c)[n]?.value]));
    const check = (when) => {
      const all = w.carts().filter((c) => c.position.z === 4.5);
      for (const [i, [kind, nbt, wanted]] of RANGES.slice(0, when ? -1 : undefined).entries()) assert.deepEqual(read(all[i], Object.keys(wanted)), wanted, `${kind} ${nbt}${when}`);
    };
    check('');
    await w.summon('chest', 1.5, y, 11.5, '{Items:[{Slot:0b,id:"minecraft:emerald",count:64}]}');
    await w.serv.saveEverything();
    await w.stop();
    w = await open(folder, '1.21.4', { savingInterval: false });
    await until('the carts back', () => w.carts().length >= RANGES.length + 1);
    check(', read again');
    assert.deepEqual(w.sums(), { diamond: 64, emerald: 64 }, 'the other carts saved');
    await w.stop();
    // (a region file goes on after a write that failed)
    const anvil = new (h.req('prismarine-provider-anvil').Anvil('1.21.4'))(path.join(scratch, 'ranges'));
    const nbt = (type, value) => ({ type: 'compound', name: '', value: { a: { type, value } } });
    await assert.rejects(anvil.saveRaw(0, 0, nbt('short', 100000)));
    await anvil.saveRaw(0, 0, nbt('short', 7));
    assert.equal((await anvil.loadRaw(0, 0)).value.a.value, 7, 'written after a write that failed');
    await anvil.close();
  });

  // ---- a stack of the inventory split (a right click) with a chest and with a cart open, moved with a number key before 1.9: nothing
  // else of the window changes
  for (const version of ['1.21.4', '1.8.8']) await part(`${version}, clicks in a window lose and double nothing`, async () => {
    const w = await open(path.join(scratch, `clicks-${version}`), version, { savingInterval: false });
    const { serv, bot, player } = w;
    await stand(w);
    const cart = await w.summon('chest', 4.5, y, 4.5);
    cart.slots[17] = w.item('diamond', 6);
    await w.set(6, y, 4, 'chest');
    await w.fill(6, y, 4, 'chest', [...new Array(17).fill(null), w.item('emerald', 6)]);
    player.inventory.updateSlot(17, w.item('iron_ingot', 10));
    player.inventory.updateSlot(37, w.item('gold_ingot', 3));
    const before = w.sums();
    for (const what of ['cart', 'chest']) {
      if (what === 'cart') await w.openCart(cart);
      else {
        void serv.containers.openAt?.(player, player.world, at(6, y, 4));
        bot._client.write('block_place', { hand: 0, location: { x: 6, y, z: 4 }, direction: 1, cursorX: 8, cursorY: 8, cursorZ: 8, insideBlock: false, worldBorderHit: false, sequence: 1, heldItem: undefined });
        await until('the chest\'s window', () => player.customWindow);
      }
      const window = player.customWindow;
      // (the inventory's slot 17 is the window's 27 + 17 - 9)
      const click = (slot, mouseButton, mode) => { bot._client.write('window_click', { windowId: player.windowId, slot, mouseButton, mode, action: 1, stateId: -1, changedSlots: [], cursorItem: undefined, item: { blockId: -1, present: false } }); return sleep(30); };
      await click(35, 1, 0);
      assert.deepEqual([window.slots[17]?.count, window.slots[35]?.count, window.selectedItem?.count], [6, 5, 5], `${version}, ${what}: half the stack on the cursor, the ${what}'s own left`);
      await click(35, 0, 0);
      if (version === '1.8.8') {
        // (over the cart's stack: the hotbar's goes to a free place of the player's)
        await click(17, 1, 2);
        assert.ok(!window.slots[17] && /diamond|emerald/.test(window.slots[27 + 27 + 1]?.name), `${version}, ${what}: a number key takes it`);
      }
      const now = w.sums();
      assert.deepEqual(now, before, `${version}, ${what}: nothing lost nor doubled`);
      window.close();
      await sleep(50);
    }
    await w.stop();
  });

  // ---- before 1.9, the number keys over every slot of a window, among stacks alike and not, full and not: a sword was lost, and
  // the search for a place went back on the stacks' own slot numbers until the server's memory was full
  await part('1.8.8, the number keys lose and double nothing', async () => {
    const w = await open(path.join(scratch, 'number-keys'), '1.8.8', { savingInterval: false });
    const { serv, bot, player } = w;
    await stand(w);
    const errors = [];
    serv.on('error', (e) => errors.push(String(e)));
    const cart = await w.summon('chest', 4.5, y, 4.5);
    const stock = [['stone', 5], ['stone', 64], ['diamond', 10], ['iron_sword', 1], ['stick', 40], null, ['iron_sword', 1], null];
    let moved = 0;
    for (const every of [2, 1]) {
      // (half of the slots free, then none in the inventory: put there before the window, which shares the player's stacks)
      for (let i = 0; i < 63; i++) {
        const s = i % every ? null : stock[(i >> 1) * 3 % 8] ?? (every === 1 ? ['stick', 64] : null);
        if (i < 27) cart.slots[i] = s && w.item(...s);
        else player.inventory.updateSlot(i - 18, s && w.item(...s));
      }
      await w.openCart(cart);
      const window = player.customWindow;
      const all = w.sums(), started = Date.now();
      for (let i = 0; i < 400; i++) {
        const slot = i * 20 % 63, key = (i + Math.floor(i / 63)) % 9, was = window.slots[slot];
        bot._client.write('window_click', { windowId: player.windowId, slot, mouseButton: key, mode: 2, action: i, item: { blockId: -1 } });
        await sleep(4);
        if (window.slots[slot] !== was) moved++;
        assert.deepEqual([w.sums(), errors], [all, []], `the key ${key + 1} over the slot ${slot} (click ${i})`);
      }
      // (18 to 20 s with nothing wrong, most of it the count of every stack after each click)
      assert.ok(Date.now() - started < 60000, 'each at once');
      window.close();
      await sleep(50);
    }
    assert.ok(moved > 200, `the keys move the stacks (${moved} times)`);
    await w.stop();
  });

  // ---- an item this version does not know: kept in its slot until something is put there, which is kept then
  await part('what is put in the slot of an unknown item kept', async () => {
    const folder = path.join(scratch, 'unknown');
    let w = await open(folder, '1.21.4', { savingInterval: false });
    await stand(w);
    const cart = await w.summon('chest', 4.5, y, 4.5, '{Items:[{Slot:0b,id:"minecraft:nope",count:3},{Slot:5b,id:"minecraft:nope",count:4}]}');
    w.player.inventory.updateSlot(9, w.item('diamond', 64));
    await w.openCart(cart);
    await w.bot.clickWindow(27, 0, 1);
    await until('the diamonds in the cart', () => cart.slots[0]?.count === 64);
    await w.serv.saveEverything();
    await w.stop();
    w = await open(folder, '1.21.4', { savingInterval: false });
    await until('the cart back', () => w.carts().length === 1);
    assert.deepEqual(w.serv.entityToNbt(w.carts()[0]).Items.value.value.map((i) => [i.Slot.value, i.id.value]), [[0, 'minecraft:diamond'], [5, 'minecraft:nope']], 'the player\'s stack kept, and the unknown one nobody replaced');
    await w.stop();
  });

  // ---- the entities of every version saved and read: a chest's cart and what it holds, a mob on another, a stack on the ground,
  // a mob; read twice, once each; what is not played as it was read; one taken away does not come back
  for (const version of (arg('--versions') ?? '1.21.4,1.16.5,1.12.2,1.8.8').split(',')) await part(`${version}, the entities saved and read`, async () => {
    const folder = path.join(scratch, `kept-${version}`);
    let w = await open(folder, version, { savingInterval: false, 'view-distance': 3 });
    const { mcData } = w.serv;
    await stand(w);
    const named = w.item('stone', 7);
    const chest = await w.summon('chest', 4.5, y, 4.5);
    chest.slots[0] = named;
    chest.slots[26] = w.item('diamond', 64);
    const ridden = w.serv.vehicles.spawn('minecart', w.player.world, at(6.5, y, 4.5));
    const type = (n) => Object.values(mcData.entitiesByName).find((e) => e.name.toLowerCase() === n);
    const pig = w.serv.spawnMob(type('pig').id, w.player.world, at(6.5, y, 4.5));
    w.serv.vehicles.startRiding(pig, ridden, true);
    const cow = w.serv.spawnMob(type('cow').id, w.player.world, at(8.5, y, 4.5));
    Object.assign(cow, { health: 3, customMotion: true });
    w.serv.vehicles.dropAt(chest, w.item('apple', 5));
    await w.set(2, y, 4, 'chest');
    await w.fill(2, y, 4, 'chest', [w.item('emerald', 9)]);
    // (one Space Squid does not play)
    const frame = { id: { type: 'string', value: mcData.version['<']('1.11') ? 'ItemFrame' : 'minecraft:item_frame' }, Pos: { type: 'list', value: { type: 'double', value: [9.5, y + 1, 9.5] } }, ItemRotation: { type: 'byte', value: 5 } };
    assert.ok(await w.serv.keepEntity(w.player.world, frame), `${version}: kept`);
    const what = (list) => list.map((e) => [String(e.name).toLowerCase(), e.vehicleKind, e.item?.name, e.item?.count, e.type === 'mob' ? e.health : undefined, e.vehicle?.vehicleKind].filter((v) => v !== undefined).join(' ')).sort();
    const entities = () => what(Object.values(w.serv.entities).filter((e) => e.type !== 'player'));
    const wanted = ['chest_minecart chest_minecart', 'cow 3', 'item apple 5', 'minecart minecart', 'pig 10 minecart'];
    assert.deepEqual(entities(), wanted, `${version}: before (${entities()})`);
    const uuid = chest.uuid;
    for (let i = 0; i < 2; i++) {
      await w.serv.saveEverything();
      assert.deepEqual(w.warned.filter((m) => /save|Entit/.test(m)), [], `${version}: saved without a word`);
      await w.stop();
      w = await open(folder, version, { savingInterval: false, 'view-distance': 3 });
      await until(`${version}: the entities back`, () => w.carts().length === 2);
      await sleep(100);
      assert.deepEqual(entities(), wanted, `${version}: read again (${i + 1}: ${entities()})`);
      assert.deepEqual(w.sums(), { stone: 7, diamond: 64, apple: 5, emerald: 9 }, `${version}: what they hold`);
      assert.equal(w.carts()[0].uuid, uuid, `${version}: the same one`);
      const files = new (h.req('prismarine-provider-anvil').Anvil(version))(path.join(folder, mcData.version['>=']('1.17') ? 'entities' : 'region'));
      const chunk = (await files.loadRaw(0, 0)).value;
      await files.close();
      const kept = (chunk.Entities ?? chunk.Level.value.Entities).value.value;
      assert.deepEqual(kept.filter((e) => e.ItemRotation).map((e) => e.ItemRotation.value), [5], `${version}: a frame as it was read`);
    }
    w.carts()[0].kill();
    for (const e of Object.values(w.serv.entities)) if (/^item$/i.test(e.name)) e.destroy();
    await w.serv.saveEverything();
    await w.stop();
    w = await open(folder, version, { savingInterval: false, 'view-distance': 3 });
    await until(`${version}: the other back`, () => w.carts().length === 1);
    await sleep(100);
    assert.deepEqual(entities(), wanted.slice(1).filter((e) => !/^item/.test(e)), `${version}: gone for good`);
    // (put away with its chunk, and back with it)
    await w.player.teleport(at(600.5, y, 6.5));
    await until(`${version}: its chunk left (${w.player.position})`, () => w.carts().length === 0, 12000);
    await w.serv.saveEverything();
    await w.player.teleport(at(4.5, y, 6.5));
    await until(`${version}: its chunk again`, () => w.carts().length === 1);
    await sleep(100);
    assert.deepEqual(entities(), wanted.slice(1).filter((e) => !/^item/.test(e)), `${version}: back with its chunk`);
    await w.stop();
  });
  assert.deepEqual(failures, [], `what carts hold is lost or doubled:\n${failures.join('\n')}`);
}

/** The versions single player offers beside 1.21.4: the same track ridden the same way, and every packet of it written as
 * the version's (a player of a world opened to LAN gets them serialized) */
async function versions() {
  const places = {};
  for (const version of (arg('--versions') ?? '1.21.4,1.21.6,1.20.4,1.19.3,1.16.5,1.12.2,1.8.8').split(',')) {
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
    bot._client.on('open_window', (params) => { try { serializer.createPacketBuffer({ name: 'open_window', params }); } catch (e) { bad.push(`open_window: ${e.message}`); } });
    for (const name of TOLD) {
      bot._client.on(name, (params) => {
        const ids = [params.entityId, params.vehicleId, ...(params.entityIds ?? [])];
        if (!ids.some((id) => cartIds.has(id))) return;
        told.add(name);
        try { serializer.createPacketBuffer({ name, params }); } catch (e) { bad.push(`${name} ${JSON.stringify(params)}: ${e.message}`); }
      });
    }
    // (the entities' data read again as a guest does: a type of another version's form is written, not read)
    const deserializer = h.req('minecraft-protocol').createDeserializer({ state: 'play', isServer: false, version, customPackets: {}, noErrorLogging: true });
    const read = [];
    bot._client.on('entity_metadata', (params) => {
      try {
        const { metadata } = deserializer.parsePacketBuffer(serializer.createPacketBuffer({ name: 'entity_metadata', params })).data.params;
        const words = (all) => all.map(({ key, type, value }) => [key, type, value?.itemCount ? [value.itemId ?? value.blockId, value.itemCount] : value?.value ?? value]);
        assert.deepEqual(words(metadata), words(params.metadata));
        read.push(...metadata.map(({ value }) => value));
      } catch (e) { bad.push(`entity_metadata ${JSON.stringify(params)}: ${e.message}`); }
    });
    // (what a player who joins the world is told of the others, a place whole too: written as the version's)
    const pig = Object.values(mcData.entitiesByName).find((e) => /^pig$/i.test(e.name));
    const stack = new serv.PrismarineItem(mcData.itemsByName.stick.id, 3);
    for (const e of [player, serv.spawnMob(pig.id, player.world, player.position), serv.spawnObject(serv.entityTypeId(['item'], 'object'), player.world, player.position, { item: stack }), serv.spawnExperienceOrb(player.world, player.position, 5)].filter(Boolean)) {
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
    // ---- the others, by their name of the version: their NBT, their data told, a hopper's cart under a chest, a chest's window,
    // what they leave (before 1.19 a plain cart and its block)
    player.gameMode = 1;
    const items = (n) => `Items:[{Slot:0b,id:"minecraft:stone",${mcData.version['>=']('1.20.5') ? 'count:' : 'Count:'}${n}${mcData.version['>=']('1.20.5') ? '' : 'b'}}]`;
    const summon = async (kind, x, z, nbt = '{}') => {
      const before = new Set(serv.vehicles.all);
      const name = idOf(serv, kind);
      await useCommand(serv, player, `summon ${name} ${x}.5 ${y} ${z}.5 ${nbt}`);
      const made = [...serv.vehicles.all].find((c) => !before.has(c));
      assert.equal(made?.vehicleKind, `${kind}_minecart`, `${version}: ${name} summoned`);
      const back = serv.entityToNbt(made);
      assert.equal(back.id.value.replace('minecraft:', ''), name, `${version}: saved under its name`);
      return made;
    };
    await tick();
    const chest = await summon('chest', 3, 12, `{${items(7)}}`);
    assert.equal(chest.slots[0]?.count, 7, `${version}: what it holds`);
    await player.teleport(new Vec3(3.5, y, 10.5));
    await sleep(40);
    bot._client.write('use_entity', { target: chest.id, mouse: 0, hand: 0, sneaking: false, x: 0, y: 0, z: 0 });
    await until(`${version}: its window`, () => bot.currentWindow?.slots[0]?.count === 7);
    player.customWindow.close();
    const burning = await summon('furnace', 6, 12, '{Fuel:3s}');
    await summon('command_block', 9, 12, `{Command:"say x",CustomName:${mcData.version['>=']('1.13') ? '\'"Nom"\'' : '"Nom"'}}`);
    const tnt = await summon('tnt', 12, 12);
    await serv.hurt(tnt, 1, { cause: 'lava' });
    // (not before what follows: its time is random)
    assert.ok(tnt.fuse >= 0, `${version}: lava lights it`);
    tnt.fuse = 30;
    await summon('spawner', 14, 12);
    const sucking = await summon('hopper', 12, 8);
    await set(12, y + 1, 8, 'chest');
    serv.containers.writeSlots(await serv.containers.entityAt(player.world, new Vec3(12, y + 1, 8), 'chest'), [null, new serv.PrismarineItem(mcData.itemsByName.stick.id, 2)]);
    await tick(3);
    assert.equal(sucking.slots[0]?.count, 2, `${version}: it empties the chest above it`);
    assert.ok(!burning.lit && tnt.fuse >= 0 && told.has('entity_status'), `${version}: a furnace out, TNT lit`);
    await tick(3);
    await sleep(30);
    serv.vehicles.all.forEach((c) => { if (c !== chest && c !== sucking) c.kill(); });
    const fallen = () => Object.values(serv.entities).filter((e) => /^item$/i.test(e.name) && e.item).map((e) => [e.item.name, e.item.count]);
    for (const [name, count] of fallen()) assert.fail(`${version}: ${count} ${name} on the ground too early`);
    await serv.hurt(chest, 5, { cause: 'cactus' });
    await serv.hurt(sucking, 5, { cause: 'cactus' });
    const sum = {};
    for (const [name, count] of fallen()) sum[name] = (sum[name] ?? 0) + count;
    assert.deepEqual(sum, mcData.version['<']('1.19') ? { chest: 1, hopper: 1, minecart: 2, stick: 2, stone: 7 } : { chest_minecart: 1, hopper_minecart: 1, stick: 2, stone: 7 }, `${version}: what they leave`);
    assert.ok(read.some((v) => v?.itemCount === 3) && read.includes('say x') && read.some((v) => /Nom/.test(JSON.stringify(v))), `${version}: a stack on the ground, a cart's command and its name read by a guest`);
    assert.deepEqual(bad, [], `${version}: packets its protocol does not write, or not as they are read`);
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
    const server = await vanillaServer({ dir: path.join(scratch, 'vanilla'), port });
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
  if (!only || only.includes('kinds')) await extrasKinds();
  if (!only || only.includes('saves')) await saves();
  if (!only || only.includes('versions')) await versions();
  for (const name of names) {
    const { d, trace, errors, stop } = await squidDriver(name);
    // (a horse gets a point of its health back one tick in 900, by chance: AbstractHorse.aiStep)
    const { random } = Math;
    if (name === 'riderFalls') Math.random = () => 0.99993;
    try { await SCENARIOS[name](d); } finally { Math.random = random; await stop(); }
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
