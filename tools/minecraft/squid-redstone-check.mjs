#!/usr/bin/env node
// The browser's single player redstone and pistons (Space Squid: @zardoy/flying-squid, Orthros' patch of it:
// dist/lib/redstone/) against the game's own: circuits built by commands and driven by a player (levers pulled, buttons
// pressed, a comparator's mode, items dropped on plates and strings, containers filled, pistons, slime, a flying
// machine), every block of each read back from the server tick by tick, compared with what a vanilla 1.21.4 server did
// with the same circuit, the same commands, the same uses at the same ticks (tools/minecraft/squid-redstone-traces.json,
// recorded with --vanilla). Then what a trace does
// not show: a world's pending ticks saved and loaded (a clock goes on after the world is opened again), the blocks a
// player places (their states as the game's getStateForPlacement), comparators reading containers; for pistons
// (pistonExtras) what their clients are told, a world saved while blocks move, the entities they move.
//   node tools/minecraft/squid-redstone-check.mjs <client tree> [--squid <copy>] [--anvil <copy>] [--only <scenario>]
//   node tools/minecraft/squid-redstone-check.mjs <client tree> --vanilla [--port 26004]   records the traces: a scratch
//     vanilla 1.21.4 server (lock.json client.redstoneTables.server: official-server.mjs) on 127.0.0.1:<port>, RCON on
//     <port>+1, its game frozen and stepped a tick at a time (/tick), a mineflayer bot as its player; ~1 GB of heap
// --squid, --anvil: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one.
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { javaFor, officialServer } from './official-server.mjs';

/** A command as the player types it; one the game refuses in its own words (a /fill with nothing to fill: an error, as the
 * vanilla server's FillCommand) is an answer, as RCON gives the vanilla server's — not a failure of the check */
const useCommand = (serv, player, c) => serv.commands.use(c, { player }, true).catch((err) => {
  if (!err?.userError) throw err;
  return { error: err.message };
});
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && !['--vanilla'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-redstone-traces.json');
const scratch = `/tmp/orthros-scratch/squid-redstone-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid'), anvil: arg('--anvil') });
const { Vec3 } = h.req('vec3');

// ================================================================================================ the scenarios
// (each in its own place on a stone floor at y 10 — the same coordinates on both servers: a wire's update order depends
// on where it is —, a scenario's place cleared before the next one)
const Y = 11;
const at = (x, y, z) => [x, y, z];
const SCENARIOS = {
  /** a lever, 15 wires, a lamp: the wire's power down the line, the lamp lit at once and put out 4 ticks after */
  async lampWire(d) {
    await d.cmd(`setblock 0 ${Y} 0 lever[face=floor,facing=east]`);
    await d.cmd(`fill 1 ${Y} 0 15 ${Y} 0 redstone_wire`);
    await d.cmd(`setblock 16 ${Y} 0 redstone_lamp`);
    await d.watch([at(0, Y, 0), at(1, Y, 0), at(8, Y, 0), at(15, Y, 0), at(16, Y, 0)]);
    await d.ticks(2);
    await d.use(at(0, Y, 0));
    await d.ticks(4);
    await d.use(at(0, Y, 0));
    await d.ticks(8);
  },
  /** a lever between an oak door and an iron door, a lamp: both doors open and shut with it */
  async doorsLever(d) {
    await d.cmd(`setblock 1 ${Y} 4 lever[face=floor,facing=north]`);
    await d.cmd(`setblock 2 ${Y} 4 oak_door[facing=west,half=lower]`);
    await d.cmd(`setblock 2 ${Y + 1} 4 oak_door[facing=west,half=upper]`);
    await d.cmd(`setblock 0 ${Y} 4 iron_door[facing=east,half=lower]`);
    await d.cmd(`setblock 0 ${Y + 1} 4 iron_door[facing=east,half=upper]`);
    await d.cmd(`setblock 1 ${Y} 5 redstone_lamp`);
    await d.cmd(`setblock 1 ${Y} 3 oak_trapdoor[facing=north]`);
    await d.cmd(`setblock 1 ${Y + 1} 4 oak_fence_gate[facing=north]`);
    await d.watch([at(1, Y, 4), at(2, Y, 4), at(2, Y + 1, 4), at(0, Y, 4), at(0, Y + 1, 4), at(1, Y, 5), at(1, Y, 3), at(1, Y + 1, 4)]);
    await d.ticks(2);
    await d.use(at(1, Y, 4));
    await d.ticks(4);
    // (an iron door does not open by hand; an oak door does)
    await d.use(at(0, Y, 4));
    await d.use(at(2, Y, 4));
    await d.ticks(2);
    await d.use(at(1, Y, 4));
    await d.ticks(6);
  },
  /** a wooden pressure plate with an item on it: a door and a lamp beside it; the item taken, the plate up 20 ticks later at most */
  async plate(d) {
    await d.cmd(`setblock 1 ${Y} 8 oak_pressure_plate`);
    await d.cmd(`setblock 2 ${Y} 8 oak_door[facing=west,half=lower]`);
    await d.cmd(`setblock 2 ${Y + 1} 8 oak_door[facing=west,half=upper]`);
    await d.cmd(`setblock 1 ${Y} 9 redstone_lamp`);
    await d.cmd(`setblock 0 ${Y} 8 stone_pressure_plate`);
    await d.cmd(`setblock 0 ${Y} 9 redstone_lamp`);
    await d.cmd(`setblock 1 ${Y} 7 light_weighted_pressure_plate`);
    await d.watch([at(1, Y, 8), at(2, Y, 8), at(2, Y + 1, 8), at(1, Y, 9), at(0, Y, 8), at(0, Y, 9), at(1, Y, 7)]);
    await d.ticks(2);
    await d.drop([1.5, Y, 8.5]);
    await d.drop([0.5, Y, 8.5]);
    await d.drop([1.5, Y, 7.5]);
    await d.drop([1.5, Y, 7.5]);
    await d.drop([1.5, Y, 7.5]);
    await d.ticks(25);
    await d.killItems();
    await d.ticks(25);
  },
  /** five observers in a line, each watching the one before: a block changed at the end, the pulse along the line */
  async observerChain(d) {
    await d.cmd(`setblock 0 ${Y} 12 stone`);
    for (let x = 1; x <= 5; x++) await d.cmd(`setblock ${x} ${Y} 12 observer[facing=west]`);
    await d.cmd(`setblock 6 ${Y} 12 redstone_lamp`);
    await d.watch([1, 2, 3, 4, 5].map(x => at(x, Y, 12)).concat([at(6, Y, 12)]));
    await d.ticks(4);
    await d.cmd(`setblock 0 ${Y} 12 dirt`);
    await d.ticks(16);
  },
  /** two observers facing each other: a clock */
  async observerClock(d) {
    await d.cmd(`setblock 0 ${Y} 16 observer[facing=east]`);
    await d.cmd(`setblock 2 ${Y} 16 redstone_lamp`);
    await d.watch([at(0, Y, 16), at(1, Y, 16), at(2, Y, 16)]);
    await d.cmd(`setblock 1 ${Y} 16 observer[facing=west]`);
    await d.ticks(30);
  },
  /** a loop of two repeaters and wire, a pulse put in: a clock */
  async repeaterClock(d) {
    await d.cmd(`setblock 1 ${Y} 20 repeater[facing=west,delay=2]`);
    await d.cmd(`setblock 1 ${Y} 21 repeater[facing=east,delay=1]`);
    await d.cmd(`setblock 2 ${Y} 20 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 21 redstone_wire`);
    await d.cmd(`setblock 0 ${Y} 21 redstone_wire`);
    await d.cmd(`setblock 0 ${Y} 20 redstone_wire`);
    await d.watch([at(1, Y, 20), at(2, Y, 20), at(2, Y, 21), at(1, Y, 21), at(0, Y, 21), at(0, Y, 20)]);
    await d.cmd(`setblock 0 ${Y} 19 redstone_block`);
    await d.ticks(3);
    await d.cmd(`setblock 0 ${Y} 19 air`);
    await d.ticks(40);
  },
  /** a torch whose own signal comes back to its block through a repeater: it flickers, burns out, lights again 160 ticks after */
  async torchBurnout(d) {
    await d.cmd(`setblock 0 ${Y} 24 stone`);
    await d.cmd(`setblock 0 ${Y} 26 repeater[facing=south,delay=1]`);
    await d.cmd(`setblock 1 ${Y} 26 redstone_wire`);
    await d.cmd(`setblock 1 ${Y} 27 redstone_wire`);
    await d.cmd(`setblock 0 ${Y} 27 redstone_wire`);
    await d.watch([at(0, Y, 25), at(0, Y, 26), at(1, Y, 26), at(0, Y, 27)]);
    await d.cmd(`setblock 0 ${Y} 25 redstone_wall_torch[facing=south]`);
    await d.ticks(240);
  },
  /** a comparator: 15 at its back, a side input of 12 from a lever's wire; compare, then subtract (used by the player) */
  async comparatorSubtract(d) {
    await d.cmd(`setblock 0 ${Y} 30 redstone_block`);
    await d.cmd(`setblock 1 ${Y} 30 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 30 comparator[facing=west]`);
    await d.cmd(`fill 3 ${Y} 30 7 ${Y} 30 redstone_wire`);
    await d.cmd(`fill 2 ${Y} 31 2 ${Y} 34 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 35 lever[face=floor,facing=south]`);
    await d.watch([at(2, Y, 30), at(3, Y, 30), at(4, Y, 30), at(6, Y, 30), at(7, Y, 30), at(2, Y, 31), at(2, Y, 35)]);
    await d.ticks(4);
    await d.use(at(2, Y, 35));
    await d.ticks(4);
    await d.use(at(2, Y, 30));
    await d.ticks(4);
    await d.use(at(2, Y, 35));
    await d.ticks(4);
    await d.use(at(2, Y, 30));
    await d.ticks(4);
  },
  /** a chest read by a comparator: one item, nine stacks, all 27, one sword */
  async comparatorChest(d) {
    await d.cmd(`setblock 0 ${Y} 38 chest[facing=north]`);
    await d.cmd(`setblock 1 ${Y} 38 comparator[facing=west]`);
    await d.cmd(`fill 2 ${Y} 38 4 ${Y} 38 redstone_wire`);
    await d.watch([at(1, Y, 38), at(2, Y, 38), at(3, Y, 38)]);
    await d.ticks(4);
    await d.fill(at(0, Y, 38), [['stone', 1]]);
    await d.ticks(4);
    await d.fill(at(0, Y, 38), Array.from({ length: 9 }, () => ['stone', 64]));
    await d.ticks(4);
    await d.fill(at(0, Y, 38), Array.from({ length: 27 }, () => ['stone', 64]));
    await d.ticks(4);
    await d.fill(at(0, Y, 38), [['diamond_sword', 1]]);
    await d.ticks(4);
    await d.fill(at(0, Y, 38), []);
    await d.ticks(4);
  },
  /** a T flip-flop: two droppers facing each other with one item between them, both powered from a lever; a comparator reads one */
  async dropperFlipFlop(d) {
    await d.cmd(`setblock 1 ${Y} 42 dropper[facing=east]`);
    await d.cmd(`setblock 2 ${Y} 42 dropper[facing=west]`);
    await d.cmd(`setblock 0 ${Y} 42 stone`);
    await d.cmd(`setblock 0 ${Y + 1} 42 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 1 ${Y + 1} 42 redstone_wire`);
    await d.cmd(`setblock 2 ${Y + 1} 42 redstone_wire`);
    await d.cmd(`setblock 3 ${Y} 42 comparator[facing=west]`);
    await d.cmd(`setblock 4 ${Y} 42 redstone_wire`);
    await d.fill(at(1, Y, 42), [['stone', 1]]);
    await d.watch([at(1, Y, 42), at(2, Y, 42), at(3, Y, 42), at(4, Y, 42)]);
    await d.watchContainers([at(1, Y, 42), at(2, Y, 42)]);
    await d.ticks(2);
    for (let i = 0; i < 4; i++) {
      await d.use(at(0, Y + 1, 42));
      await d.ticks(7);
    }
  },
  /** a repeater locked by another one at its side */
  async repeaterLock(d) {
    await d.cmd(`setblock 0 ${Y} 46 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 1 ${Y} 46 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 46 repeater[facing=west]`);
    await d.cmd(`setblock 3 ${Y} 46 redstone_lamp`);
    await d.cmd(`setblock 2 ${Y} 47 repeater[facing=south]`);
    await d.cmd(`setblock 2 ${Y} 48 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 49 lever[face=floor,facing=north]`);
    await d.watch([at(2, Y, 46), at(3, Y, 46), at(2, Y, 47)]);
    await d.ticks(2);
    await d.use(at(2, Y, 49));
    await d.ticks(4);
    await d.use(at(0, Y, 46));
    await d.ticks(4);
    await d.use(at(2, Y, 49));
    await d.ticks(6);
    await d.use(at(0, Y, 46));
    await d.ticks(4);
  },
  /** a note block, a dispenser, a dropper, a hopper, TNT, a copper bulb and a bell on one lever; the note block tuned */
  async devices(d) {
    await d.cmd(`setblock 4 ${Y} 52 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 3 ${Y} 52 note_block`);
    await d.cmd(`setblock 5 ${Y} 52 dispenser[facing=east]`);
    await d.cmd(`setblock 4 ${Y} 53 hopper[facing=down]`);
    await d.cmd(`setblock 4 ${Y} 51 copper_bulb`);
    await d.cmd(`setblock 4 ${Y + 1} 52 tnt`);
    await d.fill(at(5, Y, 52), [['stone', 3]]);
    await d.watch([at(3, Y, 52), at(5, Y, 52), at(4, Y, 53), at(4, Y, 51), at(4, Y + 1, 52)]);
    await d.watchContainers([at(5, Y, 52)]);
    await d.ticks(2);
    await d.use(at(3, Y, 52));
    await d.ticks(2);
    await d.use(at(4, Y, 52));
    await d.ticks(8);
    await d.killItems();
    await d.use(at(4, Y, 52));
    await d.ticks(6);
    await d.use(at(4, Y, 52));
    await d.ticks(8);
    await d.killItems();
  },
  /** a tripwire between two hooks; an item on the string */
  async tripwire(d) {
    await d.cmd(`setblock 0 ${Y} 56 stone`);
    await d.cmd(`setblock 6 ${Y} 56 stone`);
    await d.cmd(`setblock 1 ${Y} 56 tripwire_hook[facing=east]`);
    await d.cmd(`setblock 5 ${Y} 56 tripwire_hook[facing=west]`);
    await d.cmd(`setblock 1 ${Y} 57 redstone_lamp`);
    await d.watch([at(1, Y, 56), at(2, Y, 56), at(3, Y, 56), at(4, Y, 56), at(5, Y, 56), at(1, Y, 57)]);
    for (let x = 2; x <= 4; x++) {
      await d.cmd(`setblock ${x} ${Y} 56 tripwire`);
      await d.ticks(1);
    }
    await d.ticks(2);
    await d.drop([3.5, Y, 56.5]);
    await d.ticks(14);
    await d.killItems();
    await d.ticks(14);
  },
  /** blocks placed by the player, looking one way or another, against a floor, a wall, a ceiling: their states */
  async placements(d) {
    const floor = [
      ['repeater', { yaw: 180, pitch: 45 }], ['repeater', { yaw: -90, pitch: 45 }], ['comparator', { yaw: 0, pitch: 45 }],
      ['observer', { yaw: 0, pitch: 90 }], ['observer', { yaw: 90, pitch: 0 }], ['lever', { yaw: 0, pitch: 45 }],
      ['redstone_torch', { yaw: 0, pitch: 45 }], ['oak_door', { yaw: 90, pitch: 30, cursor: [0.5, 1, 0.2] }],
      ['dispenser', { yaw: 0, pitch: -60 }], ['dropper', { yaw: 45, pitch: 10 }], ['hopper', { yaw: 0, pitch: 45 }],
      ['oak_trapdoor', { yaw: 160, pitch: 45 }], ['powered_rail', { yaw: -90, pitch: 45 }], ['note_block', { yaw: 0, pitch: 45 }],
      ['stone_button', { yaw: 0, pitch: 45 }], ['daylight_detector', { yaw: 0, pitch: 45 }], ['oak_fence_gate', { yaw: 90, pitch: 45 }],
      ['iron_trapdoor', { yaw: 0, pitch: 45 }], ['tripwire_hook', { yaw: 0, pitch: 45 }], ['target', { yaw: 0, pitch: 45 }]
    ];
    const watch = floor.map((_, i) => at(i, Y, 70)).concat([at(7, Y + 1, 70)]);
    // (a wall to the south of a second row: its north face clicked)
    await d.cmd(`fill 0 ${Y} 76 20 ${Y + 1} 76 stone`);
    const wall = [
      ['lever', { face: 2, yaw: 0, pitch: 0 }], ['redstone_torch', { face: 2, yaw: 0, pitch: 0 }], ['tripwire_hook', { face: 2, yaw: 0, pitch: 0 }],
      ['stone_button', { face: 2, yaw: 0, pitch: 0 }], ['oak_trapdoor', { face: 2, yaw: 0, pitch: 0, cursor: [0.5, 0.8, 0] }],
      ['hopper', { face: 2, yaw: 0, pitch: 0 }], ['oak_button', { face: 2, yaw: 20, pitch: 0 }], ['repeater', { face: 2, yaw: 0, pitch: 0 }]
    ];
    const watch2 = wall.map((_, i) => at(i * 2, Y, 75));
    // (a lamp beside a redstone block: lit as it is placed; dust beside the floor's lever)
    await d.cmd(`setblock 22 ${Y} 70 redstone_block`);
    // (a torch against a slab's side, a block north of where it goes: the wall torch the game works out along the whole
    // look, on that block — not a standing torch on the floor, the next direction looked at)
    await d.cmd(`setblock 2 ${Y} 73 stone_slab[type=bottom]`);
    await d.cmd(`setblock 3 ${Y} 72 stone`);
    await d.watch(watch.concat(watch2, [at(23, Y, 70), at(5, Y, 71), at(3, Y, 73)]));
    for (const [i, [item, options]] of floor.entries()) await d.place(item, at(i, Y - 1, 70), options);
    for (const [i, [item, options]] of wall.entries()) await d.place(item, at(i * 2, Y, 76), { dz: -1, ...options });
    await d.place('redstone_lamp', at(23, Y - 1, 70), { yaw: 0, pitch: 45 });
    await d.place('redstone', at(5, Y - 1, 71), { yaw: 0, pitch: 45, dz: 0.5 });
    await d.place('redstone_torch', at(2, Y, 73), { face: 5, cursor: [1, 0.25, 0.5], yaw: 80, pitch: 30, dx: 2, dz: 2.5 });
    // (a second's ticks: the daylight detector's update — every 20 game ticks, whatever the recording's phase —, the
    // gate beside it opened by it)
    await d.ticks(21);
  },
  /** a trapped chest opened and closed by the player: its signal to a lamp; a comparator behind a wall reading a barrel,
   * then the barrel taken away */
  async trappedChest(d) {
    await d.cmd(`setblock 2 ${Y} 80 trapped_chest[facing=north]`);
    await d.cmd(`setblock 3 ${Y} 80 redstone_lamp`);
    await d.cmd(`setblock 2 ${Y - 1} 80 redstone_lamp`);
    await d.cmd(`setblock 5 ${Y} 80 barrel[facing=up]`);
    await d.cmd(`setblock 6 ${Y} 80 stone`);
    await d.cmd(`setblock 7 ${Y} 80 comparator[facing=west]`);
    await d.cmd(`setblock 8 ${Y} 80 redstone_wire`);
    await d.watch([at(2, Y, 80), at(3, Y, 80), at(2, Y - 1, 80), at(7, Y, 80), at(8, Y, 80)]);
    await d.ticks(2);
    await d.use(at(2, Y, 80));
    await d.ticks(6);
    await d.closeWindow();
    await d.ticks(8);
    await d.fill(at(5, Y, 80), [['stone', 64], ['stone', 64], ['stone', 64]]);
    await d.ticks(4);
    // (the barrel taken away: the comparator behind the wall told — Containers.dropContentsOnDestroy)
    await d.cmd(`setblock 5 ${Y} 80 air`);
    await d.ticks(4);
  },
  /** wire up and down blocks, a dot turned into a cross by the player and back, a torch inverter, a block powered by a repeater */
  async wireShapes(d) {
    await d.cmd(`setblock 0 ${Y} 84 redstone_block`);
    await d.cmd(`setblock 1 ${Y} 84 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 84 stone`);
    await d.cmd(`setblock 2 ${Y + 1} 84 redstone_wire`);
    await d.cmd(`setblock 3 ${Y} 84 redstone_wire`);
    await d.cmd(`setblock 4 ${Y} 84 stone`);
    await d.cmd(`setblock 5 ${Y} 84 redstone_wall_torch[facing=east]`);
    await d.cmd(`setblock 6 ${Y} 84 redstone_wire`);
    await d.cmd(`setblock 7 ${Y} 84 repeater[facing=west]`);
    await d.cmd(`setblock 8 ${Y} 84 stone`);
    await d.cmd(`setblock 8 ${Y + 1} 84 redstone_lamp`);
    await d.cmd(`setblock 9 ${Y} 84 redstone_lamp`);
    await d.cmd(`setblock 12 ${Y} 86 redstone_wire`);
    await d.cmd(`setblock 12 ${Y} 87 redstone_wall_torch[facing=south]`);
    await d.watch([at(1, Y, 84), at(2, Y + 1, 84), at(3, Y, 84), at(5, Y, 84), at(6, Y, 84), at(7, Y, 84), at(8, Y + 1, 84), at(9, Y, 84), at(12, Y, 86)]);
    await d.ticks(8);
    await d.cmd(`setblock 0 ${Y} 84 air`);
    await d.ticks(8);
    await d.use(at(12, Y, 86));
    await d.ticks(2);
    await d.use(at(12, Y, 86));
    await d.ticks(2);
  },
  /** a daylight detector by day, by night, inverted by the player */
  async daylight(d) {
    await d.cmd(`setblock 0 ${Y} 90 daylight_detector`);
    await d.cmd(`setblock 1 ${Y} 90 redstone_wire`);
    await d.cmd(`setblock 2 ${Y} 90 redstone_wire`);
    await d.cmd('time set 6000');
    await d.watch([at(0, Y, 90), at(1, Y, 90), at(2, Y, 90)]);
    await d.ticks(22);
    await d.cmd('time set 13000');
    await d.ticks(21);
    await d.cmd('time set 18000');
    await d.ticks(21);
    await d.use(at(0, Y, 90));
    await d.ticks(2);
    await d.cmd('time set 6000');
  },
  /** a chest emptied through two hoppers into another chest (read by a comparator), the second hopper locked by a lever for
   * a while; items dropped on a third hopper */
  async hoppers(d) {
    await d.cmd(`setblock 4 ${Y + 2} 92 chest[facing=north]`);
    await d.cmd(`setblock 4 ${Y + 1} 92 hopper[facing=east]`);
    await d.cmd(`setblock 5 ${Y + 1} 92 hopper[facing=down]`);
    await d.cmd(`setblock 5 ${Y} 92 chest[facing=north]`);
    await d.cmd(`setblock 6 ${Y} 92 comparator[facing=west]`);
    await d.cmd(`setblock 7 ${Y} 92 redstone_wire`);
    await d.cmd(`setblock 6 ${Y + 1} 92 stone`);
    await d.cmd(`setblock 6 ${Y + 2} 92 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 10 ${Y} 92 hopper[facing=down]`);
    await d.fill(at(4, Y + 2, 92), [['stone', 3], ['dirt', 2]]);
    await d.watch([at(4, Y + 1, 92), at(5, Y + 1, 92), at(6, Y, 92), at(7, Y, 92)]);
    await d.watchContainers([at(4, Y + 2, 92), at(4, Y + 1, 92), at(5, Y + 1, 92), at(5, Y, 92), at(10, Y, 92)]);
    await d.ticks(20);
    await d.use(at(6, Y + 2, 92));
    await d.ticks(20);
    await d.use(at(6, Y + 2, 92));
    await d.ticks(40);
    await d.drop([10.5, Y + 1, 92.5]);
    await d.ticks(10);
  },
  /** pistons pushed by levers: a line of 12 blocks (a redstone block at its end lighting a lamp where it arrives), 13 that
   * cannot move, a torch broken in front, obsidian, a chest and bedrock that stop a line; then pulled back (not sticky) */
  async pistonPush(d) {
    await d.cmd(`setblock 0 ${Y} 96 piston[facing=east]`);
    await d.cmd(`fill 1 ${Y} 96 11 ${Y} 96 stone`);
    await d.cmd(`setblock 12 ${Y} 96 redstone_block`);
    await d.cmd(`setblock 13 ${Y} 97 redstone_lamp`);
    await d.cmd(`setblock 0 ${Y} 98 piston[facing=east]`);
    await d.cmd(`fill 1 ${Y} 98 13 ${Y} 98 stone`);
    await d.cmd(`setblock 0 ${Y} 97 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 16 ${Y} 96 piston[facing=east]`);
    await d.cmd(`setblock 17 ${Y} 96 stone`);
    await d.cmd(`setblock 18 ${Y} 96 torch`);
    await d.cmd(`setblock 16 ${Y} 98 piston[facing=east]`);
    await d.cmd(`setblock 17 ${Y} 98 stone`);
    await d.cmd(`setblock 18 ${Y} 98 obsidian`);
    await d.cmd(`setblock 16 ${Y} 97 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 22 ${Y} 96 piston[facing=east]`);
    await d.cmd(`setblock 23 ${Y} 96 chest[facing=north]`);
    await d.cmd(`setblock 22 ${Y} 98 piston[facing=east]`);
    await d.cmd(`setblock 23 ${Y} 98 stone`);
    await d.cmd(`setblock 24 ${Y} 98 bedrock`);
    await d.cmd(`setblock 22 ${Y} 97 lever[face=floor,facing=east]`);
    await d.watch([at(0, Y, 96), at(1, Y, 96), at(2, Y, 96), at(12, Y, 96), at(13, Y, 96), at(13, Y, 97), at(0, Y, 98), at(1, Y, 98), at(13, Y, 98),
      at(16, Y, 96), at(17, Y, 96), at(18, Y, 96), at(16, Y, 98), at(18, Y, 98), at(22, Y, 96), at(23, Y, 96), at(22, Y, 98), at(23, Y, 98)]);
    await d.ticks(2);
    await d.use(at(0, Y, 97));
    await d.use(at(16, Y, 97));
    await d.use(at(22, Y, 97));
    await d.ticks(6);
    await d.use(at(0, Y, 97));
    await d.use(at(16, Y, 97));
    await d.use(at(22, Y, 97));
    await d.ticks(6);
    await d.killItems();
  },
  /** sticky pistons: a stone pushed and pulled back; glazed terracotta pushed, not pulled; a pulse of one tick, the block
   * left in front (a redstone block set and taken away); slime and honey each taking their blocks, not each other */
  async stickyPull(d) {
    await d.cmd(`setblock 0 ${Y} 102 sticky_piston[facing=east]`);
    await d.cmd(`setblock 1 ${Y} 102 stone`);
    await d.cmd(`setblock 0 ${Y} 104 sticky_piston[facing=east]`);
    await d.cmd(`setblock 1 ${Y} 104 magenta_glazed_terracotta[facing=north]`);
    await d.cmd(`setblock 0 ${Y} 103 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 4 ${Y} 106 sticky_piston[facing=east]`);
    await d.cmd(`setblock 5 ${Y} 106 stone`);
    await d.cmd(`setblock 10 ${Y} 102 sticky_piston[facing=east]`);
    await d.cmd(`setblock 11 ${Y} 102 slime_block`);
    await d.cmd(`setblock 11 ${Y + 1} 102 stone`);
    await d.cmd(`setblock 12 ${Y} 102 stone`);
    await d.cmd(`setblock 11 ${Y} 103 honey_block`);
    await d.cmd(`setblock 12 ${Y} 103 dirt`);
    await d.cmd(`setblock 10 ${Y} 101 lever[face=floor,facing=east]`);
    await d.cmd(`setblock 16 ${Y} 102 sticky_piston[facing=east]`);
    await d.cmd(`setblock 17 ${Y} 102 honey_block`);
    await d.cmd(`setblock 17 ${Y + 1} 102 slime_block`);
    await d.cmd(`setblock 17 ${Y} 103 dirt`);
    await d.cmd(`setblock 16 ${Y} 101 lever[face=floor,facing=east]`);
    await d.watch([at(0, Y, 102), at(1, Y, 102), at(2, Y, 102), at(1, Y, 104), at(2, Y, 104), at(4, Y, 106), at(5, Y, 106), at(6, Y, 106),
      at(11, Y, 102), at(12, Y, 102), at(13, Y, 102), at(11, Y + 1, 102), at(12, Y + 1, 102), at(11, Y, 103), at(12, Y, 103),
      at(17, Y, 102), at(18, Y, 102), at(17, Y + 1, 102), at(18, Y + 1, 102), at(17, Y, 103), at(18, Y, 103)]);
    await d.ticks(2);
    await d.use(at(0, Y, 103));
    await d.use(at(10, Y, 101));
    await d.use(at(16, Y, 101));
    await d.ticks(6);
    await d.use(at(0, Y, 103));
    await d.use(at(10, Y, 101));
    await d.use(at(16, Y, 101));
    await d.ticks(6);
    await d.cmd(`setblock 4 ${Y} 107 redstone_block`);
    await d.ticks(1);
    await d.cmd(`setblock 4 ${Y} 107 air`);
    await d.ticks(6);
  },
  /** a 2 × 2 door of four sticky pistons, each side's two by a lever on a block above them (the lower one by
   * quasi-connectivity), the two levers pulled together: closed, then open again */
  async pistonDoor(d) {
    for (const [x, facing] of [[1, 'east'], [6, 'west']]) {
      await d.cmd(`setblock ${x} ${Y} 110 sticky_piston[facing=${facing}]`);
      await d.cmd(`setblock ${x} ${Y + 1} 110 sticky_piston[facing=${facing}]`);
      await d.cmd(`setblock ${x} ${Y + 2} 110 stone`);
      await d.cmd(`setblock ${x} ${Y + 2} 111 lever[face=wall,facing=south]`);
    }
    await d.cmd(`fill 2 ${Y} 110 2 ${Y + 1} 110 polished_andesite`);
    await d.cmd(`fill 5 ${Y} 110 5 ${Y + 1} 110 polished_andesite`);
    await d.watch([1, 2, 3, 4, 5, 6].flatMap(x => [at(x, Y, 110), at(x, Y + 1, 110)]));
    await d.ticks(2);
    await d.use(at(1, Y + 2, 111));
    await d.use(at(6, Y + 2, 111));
    await d.ticks(6);
    await d.use(at(1, Y + 2, 111));
    await d.use(at(6, Y + 2, 111));
    await d.ticks(6);
  },
  /** quasi-connectivity: a redstone block diagonally above a piston does not move it until a block beside it changes,
   * taken away it pulls the piston back through its head; an observer sees a head come out and lights a lamp */
  async pistonUpdates(d) {
    await d.cmd(`setblock 2 ${Y} 116 piston[facing=up]`);
    await d.cmd(`setblock 10 ${Y} 116 observer[facing=east]`);
    await d.cmd(`setblock 9 ${Y} 116 redstone_lamp`);
    await d.cmd(`setblock 12 ${Y} 116 piston[facing=west]`);
    await d.cmd(`setblock 12 ${Y} 117 lever[face=floor,facing=east]`);
    await d.watch([at(2, Y, 116), at(2, Y + 1, 116), at(10, Y, 116), at(9, Y, 116), at(11, Y, 116), at(12, Y, 116)]);
    await d.ticks(4);
    await d.cmd(`setblock 3 ${Y + 1} 116 redstone_block`);
    await d.ticks(4);
    await d.cmd(`setblock 1 ${Y} 116 stone`);
    await d.ticks(4);
    await d.cmd(`setblock 3 ${Y + 1} 116 air`);
    await d.ticks(4);
    await d.use(at(12, Y, 117));
    await d.ticks(6);
  },
  /** a sticky piston moving a cross of slime with a stone, wire on it, a torch on its front: the places left emptied in the
   * game's order, the wire and the torch losing their support, observers seeing the slime come and go, then pulled back */
  async slimeUpdates(d) {
    // (off the floor, which the slime would hold)
    const y = Y + 1;
    await d.cmd(`setblock 2 ${y} 120 sticky_piston[facing=east]`);
    for (const [x, z] of [[3, 119], [3, 120], [3, 121], [4, 120]]) await d.cmd(`setblock ${x} ${y} ${z} slime_block`);
    await d.cmd(`setblock 3 ${y + 1} 120 stone`);
    await d.cmd(`setblock 3 ${y + 2} 120 redstone_wire`);
    await d.cmd(`setblock 5 ${y} 120 redstone_wall_torch[facing=east]`);
    await d.cmd(`setblock 7 ${y} 120 observer[facing=west]`);
    await d.cmd(`setblock 8 ${y} 120 redstone_lamp`);
    await d.cmd(`setblock 3 ${y} 122 observer[facing=north]`);
    await d.cmd(`setblock 3 ${y} 123 redstone_lamp`);
    await d.cmd(`setblock 1 ${Y} 120 stone`);
    await d.cmd(`setblock 1 ${y} 120 lever[face=floor,facing=east]`);
    await d.watch([at(2, y, 120), at(3, y, 119), at(4, y, 119), at(3, y, 120), at(4, y, 120), at(5, y, 120), at(6, y, 120), at(3, y, 121), at(4, y, 121),
      at(3, y + 1, 120), at(4, y + 1, 120), at(3, y + 2, 120), at(4, y + 2, 120), at(7, y, 120), at(8, y, 120), at(3, y, 122), at(3, y, 123)]);
    await d.ticks(4);
    await d.use(at(1, y, 120));
    await d.ticks(8);
    await d.use(at(1, y, 120));
    await d.ticks(8);
    await d.killItems();
  },
  /** pistons placed by the player: facing away from where it looks (down, up, north, east, south), the last beside a redstone block
   * pushing at once */
  async pistonPlacements(d) {
    await d.cmd(`setblock 9 ${Y} 113 redstone_block`);
    await d.cmd(`setblock 8 ${Y} 112 stone`);
    await d.watch([at(0, Y, 113), at(2, Y, 113), at(4, Y, 113), at(6, Y, 113), at(8, Y, 113), at(8, Y, 112), at(8, Y, 111)]);
    await d.place('piston', at(0, Y - 1, 113), { yaw: 0, pitch: 90 });
    await d.place('sticky_piston', at(2, Y - 1, 113), { yaw: 0, pitch: -60 });
    await d.place('piston', at(4, Y - 1, 113), { yaw: 180, pitch: 10 });
    await d.place('sticky_piston', at(6, Y - 1, 113), { yaw: -90, pitch: 20 });
    await d.place('piston', at(8, Y - 1, 113), { yaw: 0, pitch: 0 });
    await d.ticks(4);
  },
  /** a slime flying machine eastwards: two observers, two sticky pistons, two slime blocks — each half pushes or pulls
   * the other, an observer moved by it firing the next stroke */
  async flyingMachine(d) {
    await d.watch(Array.from({ length: 10 }, (_, i) => [at(10 + i, Y + 2, 124), at(10 + i, Y + 3, 124)]).flat());
    await d.cmd(`setblock 10 ${Y + 3} 124 observer[facing=west]`);
    await d.cmd(`setblock 13 ${Y + 3} 124 observer[facing=east]`);
    // (an observer set by a command watches itself being set: its pulse over before the pistons are there)
    await d.ticks(4);
    await d.cmd(`setblock 11 ${Y + 3} 124 slime_block`);
    await d.cmd(`setblock 11 ${Y + 2} 124 sticky_piston[facing=east]`);
    await d.cmd(`setblock 12 ${Y + 2} 124 slime_block`);
    await d.cmd(`setblock 12 ${Y + 3} 124 sticky_piston[facing=west]`);
    await d.ticks(2);
    await d.cmd(`setblock 9 ${Y + 3} 124 stone`);
    await d.cmd(`setblock 9 ${Y + 3} 124 air`);
    await d.ticks(70);
  },
  /** comparators reading a jukebox — the comparator_output of its disc's song: 13, cat, pigstep, 5, each taken out again
   * — and a lectern given a book of five pages by the player: its page's signal (LecternBlockEntity.getRedstoneSignal),
   * the pulse of two ticks when a page turns (to a lamp and a wire beside it), turned twice a tick apart, to the last page
   * and back; the book taken */
  async jukeboxLectern(d) {
    await d.cmd(`setblock 22 ${Y} 4 jukebox`);
    await d.cmd(`setblock 23 ${Y} 4 comparator[facing=west]`);
    await d.cmd(`fill 24 ${Y} 4 26 ${Y} 4 redstone_wire`);
    await d.cmd(`setblock 22 ${Y} 3 redstone_lamp`);
    await d.cmd(`setblock 22 ${Y} 8 lectern[facing=north]`);
    await d.cmd(`setblock 23 ${Y} 8 comparator[facing=west]`);
    await d.cmd(`fill 24 ${Y} 8 26 ${Y} 8 redstone_wire`);
    await d.cmd(`setblock 21 ${Y} 8 redstone_lamp`);
    await d.cmd(`setblock 22 ${Y} 9 redstone_wire`);
    await d.watch([at(22, Y, 4), at(23, Y, 4), at(24, Y, 4), at(22, Y, 3), at(22, Y, 8), at(23, Y, 8), at(24, Y, 8), at(21, Y, 8), at(22, Y, 9)]);
    await d.ticks(2);
    for (const disc of ['music_disc_13', 'music_disc_cat', 'music_disc_pigstep', 'music_disc_5']) {
      await d.hold(disc);
      await d.use(at(22, Y, 4));
      await d.ticks(4);
      // (a creative player keeps the disc: the jukebox used again gives it back)
      await d.use(at(22, Y, 4));
      await d.ticks(4);
    }
    // (a song near its end — 11: 71 s, over at 1440 ticks —: stopped, the lamp off, the comparator still reading the disc;
    // taken out then, nothing told: the comparator keeps its signal — JukeboxSongPlayer.stop only notifies a playing song)
    await d.hold('music_disc_11');
    await d.use(at(22, Y, 4));
    await d.ticks(2);
    await d.songTicks(at(22, Y, 4), 1430);
    await d.ticks(14);
    await d.use(at(22, Y, 4));
    await d.ticks(4);
    await d.killItems();
    await d.hold('writable_book');
    await d.writeBook(['un', 'deux', 'trois', 'quatre', 'cinq']);
    await d.use(at(22, Y, 8));
    await d.ticks(4);
    // (its screen; then its buttons: 2 the next page, 1 the one before, 100 + n page n, 3 the book taken)
    await d.use(at(22, Y, 8));
    await d.button(2);
    await d.ticks(4);
    await d.button(2);
    await d.ticks(1);
    await d.button(2);
    await d.ticks(4);
    await d.button(104);
    await d.ticks(4);
    await d.button(1);
    await d.ticks(4);
    await d.button(3);
    await d.ticks(4);
    await d.killItems();
  },
  /** a stone button and an oak button pressed by the player; a powered rail line from a torch, 9 rails */
  async buttonsRails(d) {
    await d.cmd(`setblock 0 ${Y} 60 stone`);
    await d.cmd(`setblock 0 ${Y + 1} 60 stone_button[face=floor,facing=north]`);
    await d.cmd(`setblock 1 ${Y} 60 redstone_lamp`);
    await d.cmd(`setblock 3 ${Y} 60 stone`);
    await d.cmd(`setblock 3 ${Y + 1} 60 oak_button[face=floor,facing=north]`);
    await d.cmd(`setblock 4 ${Y} 60 redstone_lamp`);
    await d.cmd(`fill 0 ${Y} 62 9 ${Y} 62 powered_rail[shape=east_west]`);
    await d.watch([at(0, Y + 1, 60), at(1, Y, 60), at(3, Y + 1, 60), at(4, Y, 60), at(0, Y, 62), at(7, Y, 62), at(8, Y, 62), at(9, Y, 62)]);
    await d.cmd(`setblock 0 ${Y} 63 redstone_torch`);
    await d.ticks(2);
    await d.use(at(0, Y + 1, 60));
    await d.use(at(3, Y + 1, 60));
    await d.ticks(40);
  }
};

// ================================================================================================ the two servers
/** A trace: for each sample (after each tick, and the first one), the watched blocks' states and containers' counts. */
const stateString = (name, props) => `${name}${Object.keys(props).length ? `[${Object.entries(props).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join(',')}]` : ''}`;

/** The player's actions as its client sends them, the same on both servers: its look, then use_item_on (a block used,
 * or the held item placed against it); each done when the server acknowledges it (its sequence) */
const playerActions = (bot) => {
  let sequence = 0, last = 0;
  // (the physics plugin's part kept: a teleport confirmed — until it is, a server ignores the player's moves and uses)
  bot._client.on('position', (packet) => {
    bot._client.write('teleport_confirm', { teleportId: packet.teleportId });
    if (bot.entity) bot.entity.position = new Vec3(packet.x, packet.y, packet.z);
  });
  const look = (yaw, pitch) => bot._client.write('look', { yaw, pitch, flags: { onGround: false, hasHorizontalCollision: false } });
  return {
    async use(pos, { face = 1, cursor = [0.5, 0.5, 0.5], yaw = 0, pitch = 60 } = {}) {
      // (Space Squid drops a use that follows another within 15 ms: the client sends one a tick at most)
      await sleep(Math.max(0, 20 - (Date.now() - last)));
      const id = ++sequence;
      const acked = new Promise((resolve) => {
        const on = (p) => { if (p.sequenceId >= id) { bot._client.off('acknowledge_player_digging', on); resolve(); } };
        bot._client.on('acknowledge_player_digging', on);
      });
      // (the look first, a moment before: the game places by the player's head, which turns with the next server tick —
      // a client sends its look every tick)
      look(yaw, pitch);
      await sleep(120);
      bot._client.write('block_place', { hand: 0, location: { x: pos[0], y: pos[1], z: pos[2] }, direction: face, cursorX: cursor[0], cursorY: cursor[1], cursorZ: cursor[2], insideBlock: false, worldBorderHit: false, sequence: id });
      await Promise.race([acked, sleep(5000).then(() => { throw new Error(`no acknowledgement of the use of ${pos}`); })]);
      last = Date.now();
      // (the changes the use made: sent before its acknowledgement, read on the server itself anyway)
      await sleep(30);
    }
  };
};

/** the id of the last window the server opened for the player */
const openedWindow = (bot) => {
  let id = 0;
  bot._client.on('open_window', (packet) => { id = packet.windowId; });
  return () => id;
};

/** Space Squid in memory, stepped by hand (its tick interval stopped): its own blocks read */
async function squidDriver(name, expectedPhase) {
  const world = path.join(scratch, name);
  // (every scenario's place ticking, as the vanilla server's chunks are forced to: within the simulation distance)
  const { serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 });
  serv.stopTickInterval();
  const engine = serv.redstone;
  assert.ok(engine, 'Space Squid runs redstone (serv.redstone)');
  const S = engine.states;
  const L = engine.level(player.world);
  const errors = [];
  serv.warn = (m) => errors.push(String(m));
  const cmd = async (c) => {
    const r = await useCommand(serv, player, c);
    return r;
  };
  // (as the vanilla server's: the day and the weather held, no random ticks)
  for (const [rule, value] of [['advance_time', false], ['advance_weather', false], ['random_tick_speed', 0], ['spawn_mobs', false]])
    serv.setGameRule?.(rule, value);
  serv.setTime?.(6000);
  await cmd('fill 0 10 0 31 10 127 stone');
  await player.teleport(new Vec3(-2, Y, 0));
  const actions = playerActions(bot);
  const windowId = openedWindow(bot);
  let watched = [], containers = [], trace = [];
  const state = (p) => { const s = L.getBlockState(new Vec3(...p)); return stateString(S.name(s), S.props(s)); };
  const count = (p) => (serv.containers.readSlots(L.getBlockEntity(new Vec3(...p)) ?? {}, 27) ?? []).reduce((a, i) => a + (i?.count ?? 0), 0);
  const sample = (label) => trace.push({ t: label, s: watched.map(state), c: containers.map(count) });
  // (the game time's phase — gameTime % 20: a daylight detector's update tick — as the vanilla server had it, set before
  // anything is scheduled)
  serv.gameTime += ((expectedPhase ?? 0) - serv.gameTime % 20 + 20) % 20;
  const d = {
    cmd: async (c) => { await cmd(c); await sleep(0); },
    watch(list) { trace.push({ t: 'phase', s: [], c: [], phase: serv.gameTime % 20 }); watched = list; sample('start'); },
    watchContainers(list) { containers = list; },
    async ticks(n) {
      for (let i = 0; i < n; i++) {
        serv.tickCount++;
        serv.emit('tick', 0.05, serv.tickCount);
        await sleep(0);
        sample(trace.length);
      }
    },
    async use(p, options = {}) {
      await player.teleport(new Vec3(p[0] + 0.5, p[1] + 1, p[2] - 1.5));
      await sleep(10);
      await actions.use(p, options);
      sample(`use ${p}`);
    },
    /** the held item placed against a block's face, the player looking that way */
    async place(item, against, options = {}) {
      player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1));
      player.heldItemSlot = 0;
      await player.teleport(new Vec3(against[0] + 0.5 + (options.dx ?? 0), against[1] + 1 + (options.dy ?? 0), against[2] - 2.5 + (options.dz ?? 0)));
      await sleep(10);
      await actions.use(against, options);
      sample(`place ${item} ${against}`);
    },
    async drop(p) {
      const type = serv.entityTypeId(['item'], 'object');
      serv.spawnObject(type, player.world, new Vec3(...p), { velocity: new Vec3(0, 0, 0), item: new serv.PrismarineItem(serv.mcData.itemsByName.stone.id, 1), pickupTime: 1e9, deathTime: 1e9 });
      await sleep(0);
    },
    async killItems() {
      for (const e of Object.values(serv.entities)) if (e.name === 'item') e.destroy();
      await sleep(0);
    },
    /** the item the player holds (its hotbar's first slot) */
    async hold(item) {
      player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1));
      player.heldItemSlot = 0;
      await sleep(10);
    },
    /** its book and quill's pages written (edit_book) */
    async writeBook(pages) {
      bot._client.write('edit_book', { hand: 0, pages });
      await sleep(50);
    },
    /** a jukebox's song played that far (its block entity's ticks_since_song_started) */
    async songTicks(p, n) {
      L.getBlockEntity(new Vec3(...p)).ticks_since_song_started = { type: 'long', value: [0, n] };
      await sleep(0);
    },
    /** a button of the window the player has open (container_button_click: a lectern's) */
    async button(n) {
      bot._client.write('enchant_item', { windowId: windowId(), enchantment: n });
      await sleep(50);
      sample(`button ${n}`);
    },
    async closeWindow() {
      bot._client.write('close_window', { windowId: player.windowId ?? 1 });
      await sleep(50);
    },
    async fill(p, stacks) {
      const pos = new Vec3(...p);
      const be = serv.containers.entityAt ? await serv.containers.entityAt(player.world, pos, S.name(L.getBlockState(pos))) : null;
      const slots = new Array(27).fill(null);
      stacks.forEach(([n, c], i) => { slots[i] = new serv.PrismarineItem(serv.mcData.itemsByName[n].id, c); });
      serv.containers.writeSlots(be, slots.slice(0, S.name(L.getBlockState(pos)) === 'chest' ? 27 : 9));
      engine.containerChanged(player.world, pos);
      sample(`fill ${p}`);
    }
  };
  /** what the player's client was sent (block_change, multi_block_change) is the server's own state */
  const stopChecked = async () => {
    await sleep(100);
    for (const p of watched) {
      const seen = bot.blockAt(new Vec3(...p));
      const actual = L.getBlockState(new Vec3(...p));
      if (seen && seen.stateId !== actual) errors.push(`the client shows ${seen.name} ${JSON.stringify(seen.getProperties())} at ${p}, the server has ${state(p)}`);
    }
    await stop();
  };
  return { d, trace: () => trace, errors, stop: stopChecked };
}

// ------------------------------------------------------------------------------------------------ a vanilla server
/** RCON (the game's remote console): a command, its answer */
const rconClient = async (port, password) => {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let buffer = Buffer.alloc(0), id = 0;
  const waiting = new Map();
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 4) {
      const len = buffer.readInt32LE(0);
      if (buffer.length < len + 4) break;
      const rid = buffer.readInt32LE(4);
      const body = buffer.subarray(12, len + 2).toString('utf8');
      buffer = buffer.subarray(len + 4);
      waiting.get(rid)?.(body);
      waiting.delete(rid);
    }
  });
  const send = (type, body) => new Promise((resolve) => {
    const rid = ++id;
    const payload = Buffer.from(body, 'utf8');
    const packet = Buffer.alloc(14 + payload.length);
    packet.writeInt32LE(10 + payload.length, 0);
    packet.writeInt32LE(rid, 4);
    packet.writeInt32LE(type, 8);
    payload.copy(packet, 12);
    waiting.set(rid, resolve);
    socket.write(packet);
  });
  await send(3, password);
  return { run: (c) => send(2, c), close: () => socket.destroy() };
};

async function vanillaServer(port) {
  const pin = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.redstoneTables;
  const { classpath, javaMajor } = officialServer(pin.version, { server: pin.server, javaMajor: pin.javaMajor });
  const dir = path.join(scratch, 'vanilla');
  fs.mkdirSync(dir, { recursive: true });
  const password = `check${process.pid}`;
  fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
  fs.writeFileSync(path.join(dir, 'server.properties'), [
    `server-ip=127.0.0.1`, `server-port=${port}`, 'online-mode=false', 'level-type=minecraft\\:flat', 'generate-structures=false',
    'spawn-protection=0', 'enable-rcon=true', `rcon.port=${port + 1}`, `rcon.password=${password}`, 'max-players=2',
    'view-distance=4', 'simulation-distance=4', 'difficulty=peaceful', 'gamemode=creative', 'spawn-monsters=false',
    'spawn-animals=false', 'spawn-npcs=false', 'sync-chunk-writes=false', 'enable-command-block=true', 'level-name=world'
  ].join('\n') + '\n');
  const java = spawn(javaFor(javaMajor), ['-Xmx1024m', '-Xms256m', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), 'net.minecraft.server.Main', '--nogui'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '', exited = false;
  java.stdout.on('data', (b) => { log += b; });
  java.stderr.on('data', (b) => { log += b; });
  java.once('exit', () => { exited = true; });
  // (whatever happens, this server is stopped with the check: its own process, by its PID)
  process.once('exit', () => { if (!exited) java.kill('SIGKILL'); });
  let rcon;
  try {
    await until('the vanilla server started, its remote console listening', () => {
      if (exited) throw new Error(`the vanilla server stopped:\n${log.slice(-2000)}`);
      return /Done \(/.test(log) && /RCON running/.test(log);
    }, 180000);
    rcon = await rconClient(port + 1, password);
  } catch (e) {
    java.kill('SIGKILL');
    throw e;
  }
  const stopServer = async () => {
    try { await rcon.run('stop'); } catch {}
    rcon.close();
    await Promise.race([new Promise((r) => (exited ? r() : java.once('exit', r))), sleep(20000).then(() => java.kill('SIGKILL'))]);
  };
  return { rcon, stopServer, log: () => log, pid: java.pid };
}

/** the vanilla server, frozen, stepped with /tick step 1: its blocks read back with `execute if block` */
async function vanillaDriver(server, name, registry) {
  const { rcon } = server;
  const { mineflayer } = h;
  const run = async (c) => rcon.run(c);
  const bot = mineflayer.createBot({ host: '127.0.0.1', port: server.port, username: 'Testeur', version: '1.21.4', auth: 'offline', plugins: { physics: false } });
  bot.lookAt = async () => {};
  const actions = playerActions(bot);
  const windowId = openedWindow(bot);
  await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
  await run('tick freeze');
  for (const c of ['gamerule randomTickSpeed 0', 'gamerule doDaylightCycle false', 'gamerule doWeatherCycle false', 'weather clear',
    'gamerule doMobSpawning false', 'gamerule doTileDrops true', 'time set 6000', 'forceload add 0 0 31 127', 'fill 0 10 0 31 10 127 stone', 'gamemode creative Testeur'])
    await run(c);
  await run(`tp Testeur -2 ${Y} 0`);
  await sleep(300);
  // (every forced chunk ticking before the scenario: a tick scheduled in a chunk still being loaded is dropped — an observer
  // set by a command would not see itself being set)
  for (let z = 0; z < 128; z += 16)
    for (const x of [0, 16]) await until(`the chunk at ${x} ${z} loaded`, async () => /passed/.test(await run(`execute if loaded ${x} 10 ${z}`)), 30000);
  const gameTime = async () => Number(/(-?\d+)/.exec(await run('time query gametime'))[1]);
  let watched = [], containers = [], trace = [];
  const last = new Map();
  /** a block's state: the one it had if it still has it, else property by property */
  const readState = async (p) => {
    const key = p.join(',');
    const prev = last.get(key);
    if (prev && /passed/.test(await run(`execute if block ${p.join(' ')} ${prev}`))) return prev;
    for (const block of registry.blocksArray) {
      if (!/passed/.test(await run(`execute if block ${p.join(' ')} ${block.name}`))) continue;
      const props = {};
      for (const s of block.states ?? []) {
        const values = s.type === 'bool' ? ['true', 'false'] : s.values;
        for (const v of values) {
          if (/passed/.test(await run(`execute if block ${p.join(' ')} ${block.name}[${s.name}=${v}]`))) { props[s.name] = v; break; }
        }
      }
      const str = stateString(block.name, props);
      last.set(key, str);
      return str;
    }
    return '?';
  };
  /** the blocks a scenario uses: tried first */
  const likely = ['air', 'moving_piston', 'piston', 'sticky_piston', 'piston_head', 'slime_block', 'honey_block', 'polished_andesite', 'magenta_glazed_terracotta', 'obsidian', 'bedrock', 'torch', 'redstone_block', 'redstone_wire', 'redstone_lamp', 'lever', 'repeater', 'comparator', 'observer', 'redstone_torch', 'redstone_wall_torch', 'oak_door', 'iron_door', 'oak_trapdoor', 'oak_fence_gate', 'oak_pressure_plate', 'stone_pressure_plate', 'light_weighted_pressure_plate', 'stone', 'dirt', 'dropper', 'dispenser', 'note_block', 'hopper', 'copper_bulb', 'tnt', 'tripwire', 'tripwire_hook', 'stone_button', 'oak_button', 'powered_rail', 'chest', 'jukebox', 'lectern'];
  registry.blocksArray = [...likely.map(n => registry.blocksByName[n]), ...registry.blocksArray.filter(b => !likely.includes(b.name))];
  const count = async (p) => {
    const out = await run(`data get block ${p.join(' ')} Items`);
    return [...out.matchAll(/count: (\d+)/g)].reduce((a, m) => a + Number(m[1]), 0);
  };
  const sample = async (label) => {
    if (label === 'start') trace.push({ t: 'phase', s: [], c: [], phase: (await gameTime()) % 20 });
    const s = [];
    for (const p of watched) s.push(await readState(p));
    const c = [];
    for (const p of containers) c.push(await count(p));
    trace.push({ t: label, s, c });
  };
  const d = {
    cmd: async (c) => { const r = await run(c); if (/Unknown|Incorrect|Expected|Invalid/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
    async watch(list) { watched = list; await sample('start'); },
    watchContainers(list) { containers = list; },
    async ticks(n) {
      for (let i = 0; i < n; i++) {
        const before = await gameTime();
        await run('tick step 1');
        await until('a tick stepped', async () => (await gameTime()) > before, 5000);
        await sample(trace.length);
      }
    },
    async use(p, options = {}) {
      await run(`tp Testeur ${p[0] + 0.5} ${p[1] + 1} ${p[2] - 1.5}`);
      await sleep(100);
      await actions.use(p, options);
      await sample(`use ${p}`);
    },
    async place(item, against, options = {}) {
      await run(`item replace entity Testeur hotbar.0 with ${item}`);
      await run(`tp Testeur ${against[0] + 0.5 + (options.dx ?? 0)} ${against[1] + 1 + (options.dy ?? 0)} ${against[2] - 2.5 + (options.dz ?? 0)}`);
      await sleep(100);
      await actions.use(against, options);
      await sample(`place ${item} ${against}`);
    },
    async drop(p) {
      await run(`summon item ${p.join(' ')} {Item:{id:"minecraft:stone",count:1},PickupDelay:32767,Motion:[0.0d,0.0d,0.0d]}`);
    },
    async killItems() { await run('kill @e[type=item]'); },
    async hold(item) { await run(`item replace entity Testeur hotbar.0 with ${item}`); },
    async songTicks(p, n) { await d.cmd(`data merge block ${p.join(' ')} {ticks_since_song_started:${n}L}`); },
    async writeBook(pages) {
      bot._client.write('edit_book', { hand: 0, pages });
      await sleep(150);
      await run('time query gametime');
    },
    async button(n) {
      bot._client.write('enchant_item', { windowId: windowId(), enchantment: n });
      await sleep(150);
      await run('time query gametime');
      await sample(`button ${n}`);
    },
    async closeWindow() {
      bot._client.write('close_window', { windowId: bot.currentWindow?.id ?? 1 });
      await sleep(150);
      await run('time query gametime');
    },
    async fill(p, stacks) {
      const size = /dispenser|dropper/.test(await readState(p)) ? 9 : 27;
      for (let i = 0; i < size; i++) {
        const s = stacks[i];
        await run(s ? `item replace block ${p.join(' ')} container.${i} with ${s[0]} ${s[1]}` : `item replace block ${p.join(' ')} container.${i} with air`);
      }
      await sample(`fill ${p}`);
    }
  };
  const stop = async () => {
    await run(`fill 0 ${Y} 0 31 ${Y + 4} 127 air`);
    await run('kill @e[type=!player]');
    bot.end();
    await sleep(200);
  };
  return { d: Object.assign(d, { watch: async (list) => { watched = list; await sample('start'); } }), trace: () => trace, stop };
}

// ------------------------------------------------------------------------------------------------ the traces' file
/** a trace kept small: its states named once (a palette), each sample only what changed since the one before:
 * [label, [[block, palette index]…], [[container, count]…], phase?] */
const packTrace = (trace) => {
  const palette = [], index = new Map();
  const at = (s) => { if (!index.has(s)) { index.set(s, palette.length); palette.push(s); } return index.get(s); };
  let prevS = [], prevC = [];
  const samples = trace.map((e) => {
    const s = e.s.map(at), c = e.c ?? [];
    const ds = s.flatMap((v, j) => (prevS[j] === v ? [] : [[j, v]]));
    const dc = c.flatMap((v, j) => (prevC[j] === v ? [] : [[j, v]]));
    if (e.t !== 'phase') { prevS = s; prevC = c; }
    return e.t === 'phase' ? [e.t, [], [], e.phase] : [e.t, ds, dc];
  });
  return { palette, samples };
};
const unpackTrace = ({ palette, samples }) => {
  let s = [], c = [];
  return samples.map(([t, ds, dc, phase]) => {
    if (t === 'phase') return { t, s: [], c: [], phase };
    s = [...s];
    c = [...c];
    for (const [j, v] of ds) s[j] = palette[v];
    for (const [j, v] of dc) c[j] = v;
    return { t, s, c };
  });
};
/** the recorded traces: { version, scenarios: { name: trace } } */
const readTraces = () => {
  if (!fs.existsSync(TRACES)) return { version: '1.21.4', scenarios: {} };
  const file = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
  return { version: file.version, scenarios: Object.fromEntries(Object.entries(file.scenarios).map(([n, t]) => [n, Array.isArray(t) ? t : unpackTrace(t)])) };
};
const writeTraces = (traces) => {
  const out = { version: traces.version, recorded: 'by squid-redstone-check.mjs --vanilla: a vanilla 1.21.4 server, stepped a tick at a time', scenarios: {} };
  for (const [n, t] of Object.entries(traces.scenarios)) out.scenarios[n] = packTrace(t);
  fs.writeFileSync(TRACES, JSON.stringify(out).replace(/\],\["/g, '],\n["').replace(/"palette":/g, '\n"palette":') + '\n');
};

// ================================================================================================ the checks
/** the first difference of two traces, or '' */
const traceDifference = (mine, theirs) => {
  for (let i = 0; i < Math.max(mine.length, theirs.length); i++) {
    const a = mine[i], b = theirs[i];
    if (!a || !b) return `sample ${i}: ${a ? 'only Space Squid has it' : 'only vanilla has it'} (${(a ?? b).t})`;
    if (String(a.t) !== String(b.t)) return `sample ${i}: ${a.t} here, ${b.t} in vanilla`;
    for (let j = 0; j < b.s.length; j++)
      if (a.s[j] !== b.s[j]) return `sample ${i} (${a.t}), block ${j}: ${a.s[j]}\n    vanilla: ${b.s[j]}`;
    for (let j = 0; j < (b.c ?? []).length; j++)
      if (a.c[j] !== b.c[j]) return `sample ${i} (${a.t}), container ${j}: ${a.c[j]} items, vanilla ${b.c[j]}`;
  }
  return '';
};

// ================================================================================================ what a trace does not show
/** Space Squid alone: pending ticks kept by a save, TNT, a dispenser's arrow on a target, an arrow in a button, note events,
 * a Nether portal going out */
async function extras() {
  const world = path.join(scratch, 'extras');
  let { serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 });
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };
  const setup = async () => {
    serv.stopTickInterval();
    for (const [rule, value] of [['advance_time', false], ['advance_weather', false], ['random_tick_speed', 0], ['spawn_mobs', false]]) serv.setGameRule?.(rule, value);
  };
  await setup();
  const cmd = (c) => useCommand(serv, player, c);
  let L = serv.redstone.level(player.world);
  const S = serv.redstone.states;
  const state = (x, y, z) => S.props(L.getBlockState(new Vec3(x, y, z)));
  const name = (x, y, z) => S.name(L.getBlockState(new Vec3(x, y, z)));
  await cmd('fill 0 10 0 31 10 31 stone');

  // ---- a clock's pending ticks saved with its chunk (block_ticks) and run again once the world is opened again
  await cmd(`setblock 1 ${Y} 2 repeater[facing=west,delay=4]`);
  await cmd(`setblock 1 ${Y} 3 repeater[facing=east,delay=4]`);
  for (const [x, z] of [[2, 2], [2, 3], [0, 3], [0, 2]]) await cmd(`setblock ${x} ${Y} ${z} redstone_wire`);
  await cmd(`setblock 0 ${Y} 1 redstone_block`);
  await tick(3);
  await cmd(`setblock 0 ${Y} 1 air`);
  await tick(5);
  const pending = [...L.pendingTicks.values()].length;
  assert.ok(pending > 0, 'the clock has ticks pending when the world is left');
  // (the game's save — Save and Quit's —, then the server stopped)
  await serv.saveEverything();
  await stop();
  ({ serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 }));
  await setup();
  L = serv.redstone.level(player.world);
  await until('the clock\'s chunk loaded', () => L.isLoaded(new Vec3(1, Y, 2)));
  assert.ok([...L.pendingTicks.values()].some(t => t.pos.x === 1 && t.pos.y === Y && serv.mcData.blocks[t.block].name === 'repeater'), 'the pending ticks are read back with the chunk');
  const seen = new Set();
  for (let i = 0; i < 40; i++) { await tick(); seen.add(`${state(1, Y, 2).powered}${state(1, Y, 3).powered}`); }
  assert.ok(seen.size >= 2, `the clock goes on after the world is opened again (${[...seen]})`);
  await cmd(`fill 0 ${Y} 0 3 ${Y} 4 air`);

  // ---- TNT lit by a lever: primed (the block gone, a TNT entity, 80 ticks), the explosion breaks the stone, a TNT beside it is set off
  await cmd(`setblock 10 ${Y} 10 tnt`);
  await cmd(`setblock 10 ${Y} 13 tnt`);
  await cmd(`setblock 11 ${Y} 10 lever[face=floor,facing=east]`);
  player.lastUseItemOn = undefined;
  const lever = new Vec3(11, Y, 10);
  await serv.interactWithBlock({ block: Object.assign(await player.world.getBlock(lever), { position: lever }), player });
  assert.equal(name(10, Y, 10), 'air', 'a powered TNT block is primed: its block removed');
  const tnts = () => Object.values(serv.entities).filter(e => e.name === 'tnt');
  assert.equal(tnts().length, 1, 'a primed TNT entity is spawned');
  await tick(79);
  assert.equal(tnts().length, 1, 'the TNT has not exploded before 80 ticks');
  await tick(3);
  await sleep(50);
  assert.equal(name(10, 10, 10), 'air', 'the explosion broke the stone under it');
  assert.equal(name(10, Y, 13), 'air', 'the TNT beside it was set off by the explosion (TntBlock.wasExploded)');
  assert.equal(tnts().length, 1, 'that TNT is primed, its fuse short');
  await tick(31);
  await sleep(50);
  assert.equal(tnts().length, 0, 'it exploded within 30 ticks');
  await cmd('fill 0 10 0 31 10 31 stone');
  await cmd(`fill 0 ${Y} 0 31 ${Y + 2} 31 air`);

  // ---- a dispenser shooting an arrow at a target 2 blocks away (the arrow's spread: 0.0075 × 6 a block): the target's signal; an arrow in an oak button
  await cmd(`setblock 2 ${Y} 20 dispenser[facing=east]`);
  await cmd(`setblock 5 ${Y} 20 target`);
  await cmd(`setblock 5 ${Y} 21 redstone_lamp`);
  const be = await serv.containers.entityAt(player.world, new Vec3(2, Y, 20), 'dispenser');
  serv.containers.writeSlots(be, [new serv.PrismarineItem(serv.mcData.itemsByName.arrow.id, 2)]);
  await cmd(`setblock 1 ${Y} 20 redstone_block`);
  await tick(5);
  assert.ok(Object.values(serv.entities).some(e => e.name === 'arrow'), 'the dispenser shot an arrow');
  for (let i = 0; i < 20 && !state(5, Y, 20).power; i++) await tick();
  assert.ok(state(5, Y, 20).power > 0, `the arrow hit the target: its signal ${state(5, Y, 20).power}`);
  assert.equal(state(5, Y, 21).lit, true, 'the lamp beside the target lit');
  await tick(25);
  assert.equal(state(5, Y, 20).power, 0, 'the target goes back to 0 (20 ticks for an arrow)');
  await cmd(`setblock 5 ${Y} 20 stone`);
  await cmd(`setblock 5 ${Y} 21 air`);
  await cmd(`setblock 4 ${Y} 20 oak_button[face=wall,facing=west]`);
  await cmd(`setblock 4 ${Y} 21 redstone_lamp`);
  await cmd(`setblock 1 ${Y} 20 air`);
  await tick(2);
  await cmd(`setblock 1 ${Y} 20 redstone_block`);
  for (let i = 0; i < 30 && !state(4, Y, 20).powered; i++) await tick();
  assert.equal(state(4, Y, 20).powered, true, 'an arrow pressed the oak button');
  await tick(35);
  assert.equal(state(4, Y, 20).powered, true, 'the button stays pressed while the arrow is in it');

  // ---- a note block played by a lever: the block event its client gets (a note's particle)
  const events = [];
  bot._client.on('block_action', (p) => events.push(p));
  await cmd(`setblock 20 ${Y} 20 note_block[note=5]`);
  await cmd(`setblock 21 ${Y} 20 lever[face=floor,facing=east]`);
  const lever2 = new Vec3(21, Y, 20);
  await serv.interactWithBlock({ block: Object.assign(await player.world.getBlock(lever2), { position: lever2 }), player });
  await tick(1);
  await sleep(50);
  assert.ok(events.some(e => e.location.x === 20 && e.location.z === 20 && serv.mcData.blocks[e.blockId]?.name === 'note_block'), 'the note block\'s event reaches the client');

  // ---- a Nether portal whose frame is broken goes out (Space Squid's rule, on the engine's shape updates: the old
  // update queue it relied on no longer runs)
  await cmd(`fill 24 ${Y} 2 27 ${Y + 4} 2 obsidian`);
  await cmd(`fill 25 ${Y + 1} 2 26 ${Y + 3} 2 nether_portal[axis=x]`);
  await cmd(`setblock 27 ${Y + 2} 2 air`);
  assert.equal(name(25, Y + 1, 2), 'air', 'a Nether portal whose frame is broken goes out');
  await stop();
}

/** Space Squid alone, pistons: what their clients are told (the event before its changes, the moving blocks of a chunk
 * sent meanwhile), a world saved while blocks move, the entities they move, a moving block blown up */
async function pistonExtras() {
  const world = path.join(scratch, 'piston-extras');
  let { serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 });
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); } };
  const setup = () => {
    serv.stopTickInterval();
    for (const [rule, value] of [['advance_time', false], ['advance_weather', false], ['random_tick_speed', 0], ['spawn_mobs', false]]) serv.setGameRule?.(rule, value);
  };
  setup();
  const cmd = (c) => useCommand(serv, player, c);
  let L = serv.redstone.level(player.world);
  const S = serv.redstone.states;
  const name = (x, y, z) => S.name(L.getBlockState(new Vec3(x, y, z)));
  const pull = async (x, y, z) => {
    const pos = new Vec3(x, y, z);
    await serv.interactWithBlock({ block: Object.assign(await player.world.getBlock(pos), { position: pos }), player });
  };
  const item = (x, y, z, kind = 'stone') => serv.spawnObject(serv.entityTypeId(['item'], 'object'), player.world, new Vec3(x, y, z),
    { velocity: new Vec3(0, 0, 0), item: new serv.PrismarineItem(serv.mcData.itemsByName[kind].id, 1), pickupTime: 1e9, deathTime: 1e9 });
  await cmd('fill 0 10 0 31 10 63 stone');

  // ---- a piston's event as its client gets it: the block event first, then the blocks' states — never a moving
  // piston's (the game's setBlock of those leaves the clients out: their own code moves the blocks) —, the client's
  // world the server's at the end
  await cmd(`setblock 2 ${Y} 2 sticky_piston[facing=east]`);
  await cmd(`fill 3 ${Y} 2 5 ${Y} 2 stone`);
  await cmd(`setblock 3 ${Y + 1} 2 slime_block`);
  await cmd(`setblock 2 ${Y} 3 lever[face=floor,facing=east]`);
  await tick(2);
  await sleep(50);
  const packets = [];
  const record = (kind) => (p) => packets.push({ kind, p });
  for (const kind of ['block_action', 'block_change', 'multi_block_change', 'tile_entity_data']) bot._client.on(kind, record(kind));
  const movingId = (s) => S.name(s) === 'moving_piston';
  for (const back of [false, true]) {
    packets.length = 0;
    await pull(2, Y, 3);
    await tick(4);
    await sleep(80);
    const events = packets.findIndex(e => e.kind === 'block_action');
    assert.ok(events >= 0, `the ${back ? 'retraction' : 'extension'}'s block event reaches the client`);
    const changes = packets.map((e, i) => ({ ...e, i })).filter(e => e.kind !== 'block_action' && e.kind !== 'tile_entity_data' && e.i > 0);
    // (the lever's own change comes before; every change of the event after it)
    const before = changes.filter(e => e.i < events);
    assert.ok(before.every(e => e.kind === 'block_change' && e.p.location.x === 2 && e.p.location.z === 3), `only the lever's change comes before the event (${before.map(e => e.kind)})`);
    const after = changes.filter(e => e.i > events);
    assert.ok(after.length > 0, 'the event\'s changes follow it');
    const sent = packets.flatMap(e => e.kind === 'block_change' ? [e.p.type] : e.kind === 'multi_block_change' ? e.p.records.map(r => Math.floor(r / 4096)) : []);
    assert.ok(!sent.some(movingId), 'no moving piston\'s state is sent while the blocks move');
    assert.ok(!packets.some(e => e.kind === 'tile_entity_data'), 'nor its block entity');
    for (const x of [2, 3, 4, 5, 6]) {
      const seen = bot.blockAt(new Vec3(x, Y, 2));
      assert.equal(seen?.stateId, L.getBlockState(new Vec3(x, Y, 2)), `the client has the server's block at ${x} ${Y} 2 (${seen?.name}, ${name(x, Y, 2)})`);
    }
  }
  assert.equal(name(3, Y + 1, 2), 'slime_block', 'the slime block went and came back with the line it is on');

  // ---- a chunk sent while blocks move brings them with their block entity (as the game's, getUpdateTag): the client's
  // own code draws them where they are on their way
  await cmd(`setblock 2 ${Y} 8 piston[facing=east]`);
  await cmd(`setblock 3 ${Y} 8 stone`);
  await cmd(`setblock 2 ${Y} 9 lever[face=floor,facing=east]`);
  await pull(2, Y, 9);
  await tick(1);
  assert.equal(name(4, Y, 8), 'moving_piston', 'the stone is on its way');
  packets.length = 0;
  await player.sendChunk(0, 0, L.columnAt(new Vec3(4, Y, 8)));
  await sleep(80);
  const entityAt = (x, y, z) => packets.find(e => e.kind === 'tile_entity_data' && e.p.location.x === x && e.p.location.y === y && e.p.location.z === z)?.p.nbtData?.value;
  const stoneEntity = entityAt(4, Y, 8), headEntity = entityAt(3, Y, 8);
  assert.equal(stoneEntity?.blockState?.value?.Name?.value, 'minecraft:stone', 'the moving stone\'s block entity comes with its chunk');
  assert.deepEqual([stoneEntity.facing.value, stoneEntity.extending.value, stoneEntity.source.value, stoneEntity.progress.value], [5, 1, 0, 0], 'facing, extending, source, its progress');
  assert.equal(headEntity?.blockState?.value?.Name?.value, 'minecraft:piston_head', 'the head going out too');
  assert.deepEqual(headEntity.blockState.value.Properties.value.facing, { type: 'string', value: 'east' }, 'its properties as the game writes them: text');
  assert.equal(bot.blockAt(new Vec3(4, Y, 8))?.name, 'moving_piston', 'the client has the moving piston where the chunk has it');
  await tick(3);
  await sleep(50);
  assert.equal(bot.blockAt(new Vec3(4, Y, 8))?.name, 'stone', 'then the stone set down');

  // ---- the entities on their way: an item lifted with the block under it, one pushed along the floor, one launched by
  // slime, one taken along by honey (off the floor: honey would hold it)
  await cmd(`setblock 2 ${Y} 20 piston[facing=up]`);
  await cmd(`setblock 2 ${Y + 1} 20 stone`);
  const lifted = item(2.5, Y + 2.2, 20.5);
  await cmd(`setblock 2 ${Y} 24 piston[facing=east]`);
  await cmd(`setblock 3 ${Y} 24 stone`);
  const pushed = item(4.5, Y + 0.2, 24.5);
  await cmd(`setblock 10 ${Y} 20 sticky_piston[facing=up]`);
  await cmd(`setblock 10 ${Y + 1} 20 slime_block`);
  const launched = item(10.5, Y + 2.2, 20.5);
  await cmd(`setblock 16 ${Y + 1} 20 sticky_piston[facing=east]`);
  await cmd(`setblock 17 ${Y + 1} 20 honey_block`);
  const carried = item(17.5, Y + 2.2, 20.5);
  await tick(15);
  assert.ok(Math.abs(lifted.position.y - (Y + 2)) < 1e-6 && Math.abs(carried.position.y - (Y + 1.9375)) < 1e-6 && carried.onGround,
    `the items rest on their blocks (${lifted.position.y}, ${carried.position.y}, on the ground: ${carried.onGround})`);
  for (const at of [[3, Y, 20], [1, Y, 24], [11, Y, 20], [15, Y + 1, 20]]) await cmd(`setblock ${at.join(' ')} redstone_block`);
  let highest = launched.position.y;
  for (let i = 0; i < 12; i++) { await tick(); highest = Math.max(highest, launched.position.y); }
  // (the game's moves: 0.51 then 0.5 up; 0.135 then 0.5 along; a block a tick up; 0.5 and 0.5 along on the honey)
  assert.ok(Math.abs(lifted.position.y - (Y + 3)) < 0.02, `an item on a block pushed up is lifted with it (${lifted.position.y})`);
  assert.ok(Math.abs(pushed.position.x - 5.135) < 1e-6, `an item in front of a pushed block is moved out of its way (${pushed.position.x}; the game: 5.135)`);
  assert.ok(highest > Y + 4, `slime launches an item (${highest})`);
  assert.ok(Math.abs(carried.position.x - 18.5) < 1e-6 && Math.abs(carried.position.y - (Y + 1.9375)) < 1e-6, `honey takes an item along (${carried.position})`);

  // ---- a world saved while blocks move: their block entities saved and read back with their chunk, the move ended
  await cmd(`setblock 2 ${Y} 30 sticky_piston[facing=east]`);
  await cmd(`setblock 3 ${Y} 30 dirt`);
  await cmd(`setblock 2 ${Y} 31 redstone_block`);
  await tick(1);
  assert.equal(name(4, Y, 30), 'moving_piston', 'the dirt is on its way when the world is left');
  await serv.saveEverything();
  await stop();
  // (no tick before the check's own: the server's ticks stopped as soon as it is up)
  ({ serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12 }, (s) => s.stopTickInterval()));
  setup();
  L = serv.redstone.level(player.world);
  await until('the chunk of the moving blocks loaded', () => L.isLoaded(new Vec3(4, Y, 30)));
  assert.equal(name(4, Y, 30), 'moving_piston', 'the moving piston is read back');
  await tick(3);
  assert.deepEqual([name(2, Y, 30), name(3, Y, 30), name(4, Y, 30)], ['sticky_piston', 'piston_head', 'dirt'], 'its move ends once the world is opened again');

  // ---- a moving block an explosion breaks drops what it carries (MovingPistonBlock.getDrops)
  await cmd(`setblock 10 ${Y} 30 piston[facing=east]`);
  await cmd(`setblock 11 ${Y} 30 cobblestone`);
  await cmd(`setblock 10 ${Y} 31 redstone_block`);
  await tick(1);
  assert.equal(name(12, Y, 30), 'moving_piston', 'the cobblestone is on its way');
  const before = Object.values(serv.entities).filter(e => e.name === 'item').length;
  await serv.explode(player.world, new Vec3(13.5, Y + 0.5, 30.5), 0.5);
  await sleep(50);
  assert.equal(name(12, Y, 30), 'air', 'the explosion broke the moving block');
  assert.ok(Object.values(serv.entities).some(e => e.name === 'item' && e.item?.name === 'cobblestone' && e.position.distanceTo(new Vec3(12.5, Y + 0.5, 30.5)) < 1.5) &&
    Object.values(serv.entities).filter(e => e.name === 'item').length > before, 'it dropped the cobblestone it carried');

  // ---- full shulker boxes a piston breaks (PushReaction.DESTROY with a block entity), one at the end of a line, one in
  // front of the head: each drops with its items in it (Block.dropResources with its block entity: the loot table's
  // copy_components, from 1.20.5 — the moving block's entity took the place of the box's, its items were lost)
  await cmd(`setblock 20 ${Y} 40 piston[facing=east]`);
  await cmd(`setblock 21 ${Y} 40 stone`);
  await cmd(`setblock 22 ${Y} 40 shulker_box`);
  await cmd(`setblock 20 ${Y} 46 piston[facing=east]`);
  await cmd(`setblock 21 ${Y} 46 red_shulker_box`);
  await tick(2);
  for (const [x, z, stacks] of [[22, 40, [['diamond', 5], ['gold_ingot', 3]]], [21, 46, [['emerald', 7]]]]) {
    const box = await serv.containers.entityAt(player.world, new Vec3(x, Y, z), name(x, Y, z));
    serv.containers.writeSlots(box, stacks.map(([kind, count]) => new serv.PrismarineItem(serv.mcData.itemsByName[kind].id, count)));
  }
  await cmd(`setblock 19 ${Y} 40 redstone_block`);
  await cmd(`setblock 19 ${Y} 46 redstone_block`);
  await tick(6);
  await sleep(50);
  const contents = (item) => (item?.componentMap?.get('container')?.data.contents ?? []).filter((c) => c.itemCount)
    .map((c) => `${serv.mcData.items[c.itemId]?.name} x${c.itemCount}`).join(', ');
  const dropped = (x, z) => Object.values(serv.entities).filter(e => e.name === 'item' && e.position.distanceTo(new Vec3(x + 0.5, Y + 0.5, z + 0.5)) < 3)
    .map(e => `${e.item?.name} x${e.item?.count}${contents(e.item) ? ` [${contents(e.item)}]` : ''}`).sort();
  assert.equal(name(22, Y, 40), 'stone', 'the line took the box\'s place');
  assert.deepEqual(dropped(22, 40), ['shulker_box x1 [diamond x5, gold_ingot x3]'], 'a shulker box at the end of a line: itself, its items in it');
  assert.deepEqual(dropped(21, 46), ['red_shulker_box x1 [emerald x7]'], 'a shulker box the head breaks: itself, its items in it');

  // ---- a piston at the edge of the loaded chunks (Space Squid ticks them all up to the simulation distance, past the
  // view distance): nothing moves into a chunk that is not loaded — the engine reads it as air and writes nothing there,
  // the block pushed into it was lost —, nor a head. The chunk east of the pistons' is let go as when the player walks
  // away (player._unloadChunk: sendNearbyChunks)
  const cx = Math.floor(player.position.x / 16) + 2, z = Math.floor(player.position.z / 16) * 16 + 8;
  const edge = cx * 16;
  player._unloadChunk(cx, Math.floor(z / 16));
  await until('the chunk let go', () => !L.isLoaded(new Vec3(edge, Y, z)));
  await cmd(`setblock ${edge - 3} ${Y} ${z} piston[facing=east]`);
  await cmd(`setblock ${edge - 2} ${Y} ${z} gold_block`);
  await cmd(`setblock ${edge - 1} ${Y} ${z} diamond_block`);
  await cmd(`setblock ${edge - 1} ${Y} ${z + 2} piston[facing=east]`);
  await tick(2);
  assert.ok(L.isTicking(new Vec3(edge - 3, Y, z)) && !L.isLoaded(new Vec3(edge, Y, z)), 'the pistons tick, the chunk beside is not loaded');
  await cmd(`setblock ${edge - 3} ${Y} ${z - 1} redstone_block`);
  await cmd(`setblock ${edge - 1} ${Y} ${z + 3} redstone_block`);
  await tick(6);
  assert.deepEqual([edge - 3, edge - 2, edge - 1].map(x => name(x, Y, z)), ['piston', 'gold_block', 'diamond_block'], 'a line at the edge stays where it is');
  assert.equal(S.get(L.getBlockState(new Vec3(edge - 1, Y, z + 2)), 'extended'), false, 'a piston whose head would go there stays in');
  await stop();
}

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const only = arg('--only');
  const names = Object.keys(SCENARIOS).filter(n => !only || only.split(',').includes(n));
  if (args.includes('--vanilla')) {
    const port = Number(arg('--port') ?? 26004);
    const server = await vanillaServer(port);
    server.port = port;
    const registry = h.req('prismarine-registry')('1.21.4');
    const recorded = readTraces();
    try {
      for (const name of names) {
        const { d, trace, stop } = await vanillaDriver(server, name, registry);
        try { await SCENARIOS[name](d); } finally { await stop(); }
        recorded.scenarios[name] = trace();
        process.stderr.write(`vanilla ${name}: ${trace().length} samples\n`);
      }
    } finally { await server.stopServer(); }
    writeTraces(recorded);
    return;
  }
  const recorded = readTraces().scenarios;
  const failures = [];
  if (!only || only.split(',').includes('extras')) {
    await extras();
    process.stderr.write('extras: pending ticks saved and read back, TNT, a dispenser\'s arrow on a target and a button, note events, a portal going out\n');
  }
  if (!only || only.split(',').includes('pistonExtras')) {
    await pistonExtras();
    process.stderr.write('pistonExtras: the event before its changes, the moving blocks of a chunk sent meanwhile, a world saved while they move, items lifted, pushed, launched, carried, a moving block blown up, full shulker boxes broken, nothing pushed out of the loaded chunks\n');
  }
  for (const name of names) {
    const { d, trace, errors, stop } = await squidDriver(name, recorded[name]?.find(e => e.t === 'phase')?.phase);
    try { await SCENARIOS[name](d); } finally { await stop(); }
    const diff = recorded[name] ? traceDifference(trace(), recorded[name]) : 'no vanilla trace recorded';
    if (errors.length) failures.push(`${name}: ${errors[0]}`);
    if (diff) failures.push(`${name}: ${diff}`);
    process.stderr.write(`${name}: ${diff ? 'DIFFERS' : 'as vanilla'} (${trace().length} samples)\n`);
    if (args.includes('--print')) for (const s of trace()) process.stderr.write(`  ${s.t}\t${s.s.join(' | ')}${s.c?.length ? ` | ${s.c}` : ''}\n`);
  }
  assert.deepEqual(failures, [], `Space Squid's redstone is not the game's:\n${failures.join('\n')}`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-redstone-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-redstone-check FAILED: ${err?.stack ?? err}\n(kept in ${scratch})\n`);
  process.exit(1);
});
