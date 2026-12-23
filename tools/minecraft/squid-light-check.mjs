#!/usr/bin/env node
// The light of the browser's single player (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/light/)
// against the game's own: the same blocks dug, placed, filled, pushed and lit by the same commands and the same player's
// packets, then both lights of every block of the box around them, compared with what a vanilla 1.21.4 server saved
// (tools/minecraft/squid-light-traces.json, recorded with --vanilla), the client told the same and drawing by the same (the
// renderer's own code, run here). In a superflat world, a void one, the Nether and the
// End. Then what a trace does not show: (repair) a world played before there was a light engine, dark where its player dug,
// right once opened, and once only; (explosion) TNT's crater, a furnace that lights; (terrain) the generator's own light;
// (1.8.8 to 1.21.4) each version's chunks, packets and saves, with a guest; (away) light that changes beside chunks not loaded;
// (blocks) what light does in the 1.21.4 states,
// and in the older versions'.
//   node tools/minecraft/squid-light-check.mjs <client tree> [--squid <copy>] [--anvil <copy>] [--chunk <copy>] [--only <scenario>,…]
//   node tools/minecraft/squid-light-check.mjs <client tree> --vanilla [--port 26201]   records the traces: a scratch vanilla
//     1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, RCON on <port>+1, its game frozen and stepped a tick at a time,
//     its light read in what it saves
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { FLOOR_Y, squidStage, useCommand, vanillaStage } from './vanilla-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const VALUED = ['--squid', '--anvil', '--chunk', '--only', '--port'];
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !VALUED.includes(args[i - 1])) ?? '.');
const TRACES = path.join(here, 'squid-light-traces.json');
const scratch = `/tmp/orthros-scratch/squid-light-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid'), anvil: arg('--anvil'), chunk: arg('--chunk') });
const { Vec3 } = h.req('vec3');
const squidReq = createRequire(h.req.resolve('flying-squid/package.json'));
const mcData = h.req('minecraft-data')('1.21.4');
const { LightEngine } = h.lib('light/engine.js');
const { createStore, lightOf } = h.lib('light/store.js');
const { createTable } = h.lib('light/tables.js');

// ================================================================================================ the scenarios
// (on the stage's floor of stone, y 10: a block of stone 32 a side, y 11 to 42, x and z 0 to 31, set again for each)
const LOW = FLOOR_Y + 1, TOP = LOW + 31;
/** the box read, in x and z, and in y from the world's bottom */
const BOX = { x: -8, z: -8, size: 48, top: 63 };
const M = 16; // (the middle: the corner of four chunks)
const ground = async (d, block = 'stone') => {
  await d.cmd(`fill 0 ${TOP + 1} 0 31 ${TOP + 20} 31 air`);
  await d.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 ${block}`);
};
const SCENARIOS = {
  /** a hole dug by hand, deeper and deeper, a shaft, a tunnel at its foot, its mouth on the block's side; a roof over the hole */
  async digging(d) {
    await ground(d);
    await d.stand(M + 2.5, TOP + 1, M + 0.5);
    for (let y = TOP; y > TOP - 3; y--) { await d.dig([M, y, M]); await d.see(`a hole ${TOP - y + 1} deep`); }
    await d.cmd(`fill ${M} ${TOP - 20} ${M} ${M} ${TOP} ${M} air`);
    await d.see('a shaft');
    await d.cmd(`fill ${M - 12} ${TOP - 20} ${M} ${M} ${TOP - 19} ${M} air`);
    await d.see('a tunnel at its foot');
    await d.cmd(`fill 0 ${TOP - 20} ${M} ${M - 13} ${TOP - 19} ${M} air`);
    await d.see('its mouth on the side');
    await d.cmd(`setblock ${M} ${TOP} ${M} stone`);
    await d.see('a roof put on');
    await d.dig([M, TOP, M]);
    await d.see('and taken off');
    await d.cmd(`fill ${M - 4} ${TOP + 5} ${M - 4} ${M + 4} ${TOP + 5} ${M + 4} oak_planks`);
    await d.see('a canopy above');
    await d.cmd(`fill ${M - 4} ${TOP + 5} ${M - 4} ${M + 4} ${TOP + 5} ${M + 4} air`);
    await d.see('gone');
  },
  /** what gives light, in a dark room of four chunks */
  async lights(d) {
    await ground(d);
    await d.cmd(`fill ${M - 10} ${LOW + 4} ${M - 10} ${M + 9} ${LOW + 9} ${M + 9} air`);
    await d.see('a dark room');
    await d.stand(M + 0.5, LOW + 4, M + 2.5);
    await d.hold('torch');
    await d.use([M, LOW + 3, M - 1]);
    await d.see('a torch placed');
    await d.dig([M, LOW + 4, M - 1]);
    await d.see('and broken');
    for (const [block, x, z] of [['glowstone', -8, -8], ['lava', 5, -7], ['soul_lantern', -6, 6], ['sea_pickle[pickles=4,waterlogged=true]', 6, 6], ['light[level=9]', 0, 0]])
      await d.cmd(`setblock ${M + x} ${LOW + 6} ${M + z} ${block}`);
    await d.see('five lights, their halos crossed');
    await d.cmd(`setblock ${M - 8} ${LOW + 6} ${M - 8} air`);
    await d.cmd(`setblock ${M + 5} ${LOW + 6} ${M - 7} stone`);
    await d.see('two of them gone');
    await d.cmd(`setblock ${M - 3} ${LOW + 4} ${M - 3} furnace[lit=true]`);
    await d.see('a furnace lit');
    await d.cmd(`setblock ${M - 3} ${LOW + 4} ${M - 3} furnace[lit=false]`);
    await d.see('and out');
    await d.cmd(`fill ${M - 10} ${LOW + 4} ${M - 10} ${M + 9} ${LOW + 9} ${M + 9} air`);
    await d.cmd(`setblock ${M + 3} ${LOW + 3} ${M + 1} redstone_lamp`);
    await d.cmd(`setblock ${M + 3} ${LOW + 4} ${M + 1} lever[face=floor,facing=east]`);
    await d.use([M + 3, LOW + 4, M + 1]);
    await d.ticks(6);
    await d.see('a redstone lamp by its lever');
    await d.use([M + 3, LOW + 4, M + 1]);
    await d.ticks(8);
    await d.see('and off');
  },
  /** what light goes through, all or in part */
  async through(d) {
    await ground(d);
    await d.cmd(`fill 4 ${TOP - 8} 4 27 ${TOP} 27 air`);
    const roof = async (block, label = block) => { await d.cmd(`fill 4 ${TOP} 4 27 ${TOP} 27 ${block}`); await d.see(label); };
    await roof('oak_leaves[persistent=true]', 'a roof of leaves');
    await d.cmd(`fill 4 ${TOP - 3} 4 27 ${TOP} 27 oak_leaves[persistent=true]`);
    await d.see('four thick');
    await d.cmd(`fill 4 ${TOP - 8} 4 27 ${TOP} 27 water`);
    await d.see('a pool');
    await d.cmd(`fill 4 ${TOP - 8} 4 27 ${TOP} 27 air`);
    for (const block of ['glass', 'tinted_glass', 'ice', 'cobweb', 'smooth_stone_slab[type=bottom]', 'smooth_stone_slab[type=top]', 'smooth_stone_slab[type=double]', 'oak_stairs[half=bottom]',
      'oak_stairs[half=top,shape=straight,facing=east]', 'oak_trapdoor[open=false]', 'slime_block']) await roof(block);
    await d.cmd(`fill 4 ${TOP} 4 27 ${TOP} 27 oak_leaves[persistent=true]`);
    await d.cmd(`fill 4 ${TOP + 1} 4 27 ${TOP + 1} 27 snow[layers=1]`);
    await d.see('snow on leaves');
    await d.cmd(`fill 4 ${TOP + 1} 4 27 ${TOP + 1} 27 air`);
    // (doors and gates let it through, open or not; slabs side by side, one up and one down)
    await d.cmd(`fill 4 ${TOP} 4 27 ${TOP} 27 smooth_stone`);
    await d.cmd(`fill 4 ${TOP - 8} 0 4 ${TOP - 7} 3 air`);
    await d.cmd(`setblock 4 ${TOP - 8} 2 oak_door[half=lower,facing=north]`);
    await d.cmd(`setblock 4 ${TOP - 7} 2 oak_door[half=upper,facing=north]`);
    await d.see('a door at a tunnel');
    await d.cmd(`fill 10 ${TOP} 10 21 ${TOP} 15 smooth_stone_slab[type=top]`);
    await d.cmd(`fill 10 ${TOP + 1} 16 21 ${TOP + 1} 21 smooth_stone_slab[type=bottom]`);
    await d.cmd(`fill 10 ${TOP} 16 21 ${TOP} 21 air`);
    await d.see('slabs at two heights');
  },
  /** under a roof of stairs and one of slabs — what light does not leave by, and the client was drawn it leaving —, a block at a time */
  async roofs(d) {
    await ground(d, 'dirt');
    await d.cmd(`fill 12 ${TOP + 1} 12 20 ${TOP + 5} 20 oak_planks hollow`);
    await d.cmd(`fill 12 ${TOP + 5} 12 20 ${TOP + 5} 20 oak_stairs[facing=east]`);
    await d.see('a house under stairs');
    await d.stand(25.5, TOP + 1, 25.5);
    await d.cmd(`setblock 15 ${TOP + 1} 15 torch`);
    await d.see('a torch in it');
    await d.dig([22, TOP, 22]);
    await d.see('a block dug outside');
    await d.cmd(`setblock 16 ${TOP + 5} 16 stone`);
    await d.see('one of its roof changed');
    await d.cmd(`fill 12 ${TOP + 5} 12 20 ${TOP + 5} 20 oak_planks`);
    await d.see('a roof of planks');
    await d.cmd(`fill 4 ${TOP - 8} 4 27 ${TOP - 1} 27 air`);
    await d.cmd(`fill 4 ${TOP} 4 27 ${TOP + 5} 27 air`);
    await d.cmd(`fill 4 ${TOP} 4 27 ${TOP} 27 smooth_stone_slab[type=bottom]`);
    await d.see('a hall under slabs');
    await d.cmd(`setblock 14 ${TOP} 14 stone`);
    await d.see('one of them stone');
    await d.cmd(`setblock 14 ${TOP + 1} 14 torch`);
    await d.see('a torch on it');
    await d.cmd(`setblock 18 ${TOP - 8} 18 torch`);
    await d.see('another in the hall');
    await d.cmd(`setblock 18 ${TOP - 8} 18 air`);
    await d.cmd(`setblock 14 ${TOP + 1} 14 air`);
    await d.see('both gone');
    await d.cmd(`fill 4 ${TOP} 4 27 ${TOP} 27 copper_grate[waterlogged=true]`);
    await d.see('a roof of grates in water');
  },
  /** 32,768 blocks at once: the block of stone gone, back, and again with lights inside */
  async fills(d) {
    await ground(d);
    await d.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 air`);
    await d.see('all of it air');
    await d.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 stone`);
    await d.see('all of it stone');
    await d.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 glowstone outline`);
    await d.see('its faces glowstone');
    await d.cmd(`fill 1 ${LOW + 1} 1 30 ${TOP - 1} 30 air`);
    await d.see('hollow');
    await d.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 stone hollow`);
    await d.see('its faces stone');
    await d.cmd(`fill 12 ${TOP} 12 19 ${TOP} 19 air`);
    await d.see('its roof open');
  },
  /** pistons: glowstone pushed over a hole and drawn back, the hole's lid with it */
  async pistons(d) {
    await ground(d);
    await d.cmd(`fill ${M} ${TOP - 6} ${M} ${M} ${TOP} ${M} air`);
    await d.cmd(`setblock ${M - 2} ${TOP} ${M} air`);
    await d.cmd(`setblock ${M - 1} ${TOP} ${M} stone`);
    await d.cmd(`setblock ${M - 2} ${TOP} ${M} sticky_piston[facing=east]`);
    await d.see('a hole beside a piston');
    await d.cmd(`setblock ${M - 3} ${TOP} ${M} redstone_block`);
    await d.ticks(6);
    await d.see('its lid pushed on');
    await d.cmd(`setblock ${M - 3} ${TOP} ${M} stone`);
    await d.ticks(6);
    await d.see('and drawn back');
    await d.cmd(`setblock ${M - 1} ${TOP} ${M} glowstone`);
    await d.cmd(`setblock ${M - 3} ${TOP} ${M} redstone_block`);
    await d.ticks(6);
    await d.see('glowstone over it');
  },
  /** two thousand blocks anywhere in the box, whole, cut, leaking and lit: the game's own, as it left them */
  async everything(d) {
    await ground(d);
    await d.scatter(2000);
    await d.see('scattered');
    await d.scatter(2000);
    await d.see('and again');
  },
  /** over a void: light under the floor, no ground */
  async voidWorld(d) {
    await d.see('a floor in the void');
    await d.cmd(`fill 0 ${FLOOR_Y} 0 31 ${FLOOR_Y} 31 air`);
    await d.see('gone');
    await d.cmd(`fill 4 ${FLOOR_Y} 4 27 ${FLOOR_Y + 3} 27 stone`);
    await d.cmd(`setblock ${M} -64 ${M} glowstone`);
    await d.see('a slab of stone, a light on the world\'s last row');
    await d.cmd(`fill 8 -64 8 23 -64 23 stone`);
    await d.see('and a floor there');
  },
  /** in a block of netherrack: the Nether's light is its blocks' alone */
  async nether(d) {
    await d.cmd(`fill 0 40 0 31 71 31 netherrack`);
    await d.cmd('fill 4 44 4 27 60 27 air');
    await d.see('a dark hollow');
    await d.cmd('setblock 10 50 10 glowstone');
    await d.cmd('setblock 16 45 16 lava');
    await d.cmd('fill 14 44 4 14 60 27 netherrack');
    await d.cmd('setblock 14 47 16 air');
    await d.see('two lights, a wall, a hole in it');
    await d.cmd('setblock 10 50 10 air');
    await d.see('one of them gone');
  },
  /** in the End's void: its sky gives none */
  async end(d) {
    await d.cmd('fill 512 40 512 543 50 543 end_stone');
    await d.cmd('fill 516 44 516 539 50 539 air');
    await d.cmd('setblock 520 46 520 end_rod');
    await d.cmd('setblock 530 44 530 sea_lantern');
    await d.see('two lights in a basin');
    await d.cmd('setblock 530 44 530 end_stone');
    await d.see('one of them covered');
  }
};
/** where each one is played: its world, its box */
const PLACES = {
  voidWorld: { world: 'void' },
  // (inside the netherrack: around it each server has its own land)
  nether: { dimension: 'the_nether', box: { x: 1, z: 1, size: 30, bottom: 41, top: 70 } },
  end: { dimension: 'the_end', box: { x: 504, z: 504, size: 48, bottom: 0, top: 80 } }
};
const boxOf = (name) => ({ bottom: -64, ...BOX, ...PLACES[name]?.box });
const cellsOf = ({ size, bottom, top }) => size * size * (top - bottom + 1);
/** the blocks of `everything`: some of each kind for the light, whose neighbours change nothing in them */
const SCATTERED = ['air', 'air', 'air', 'stone', 'glass', 'oak_leaves[persistent=true]', 'glowstone', 'tinted_glass', 'ice', 'cobweb', 'light[level=6]', 'light[level=12]', 'dirt_path', 'farmland',
  ...['bottom', 'top'].map((t) => `smooth_stone_slab[type=${t}]`), ...['north', 'south', 'west', 'east'].flatMap((f) => ['bottom', 'top'].map((half) => `oak_stairs[facing=${f},half=${half}]`)),
  'snow[layers=1]', 'snow[layers=7]', 'snow[layers=8]', 'piston[facing=up]', 'enchanting_table', 'end_portal_frame', 'stonecutter', 'lectern', 'daylight_detector', 'sculk_sensor'];

// ================================================================================================ the light of a box
const packed = (block, sky) => block << 4 | sky;
/** a box read: a byte a block, y then z then x */
const readBox = (box, at) => {
  const out = Buffer.alloc(cellsOf(box));
  let i = 0;
  for (let y = box.bottom; y <= box.top; y++)
    for (let z = box.z; z < box.z + box.size; z++)
      for (let x = box.x; x < box.x + box.size; x++) out[i++] = at(x, y, z);
  return out;
};
const placeOf = (box, i) => [box.x + i % box.size, box.bottom + Math.floor(i / box.size ** 2), box.z + Math.floor(i / box.size) % box.size];
/** where two readings differ: undefined, or how many and the first one */
const difference = (box, got, want, blockAt) => {
  let count = 0, first;
  for (let i = 0; i < want.length; i++) if (got[i] !== want[i]) { count++; first ??= i; }
  if (!count) return undefined;
  const p = placeOf(box, first);
  return `${count} blocks of ${want.length}, the first at ${p.join(' ')} (${blockAt?.(p) ?? '?'}): block ${got[first] >> 4} sky ${got[first] & 15}, the game's ${want[first] >> 4} and ${want[first] & 15}`;
};
/** the light of what a vanilla server saved: a section's left out is the lowest row of the one above, over them all the sky */
async function savedLight(dir, box, sky) {
  const Anvil = squidReq('prismarine-provider-anvil').Anvil('1.21.4');
  const anvil = new Anvil(dir);
  const nibble = (bytes, i) => ((bytes[i >> 1] & 255) >> ((i & 1) * 4)) & 15;
  const nbt = squidReq('prismarine-nbt');
  const chunks = new Map();
  for (let cx = box.x >> 4; cx <= (box.x + box.size - 1) >> 4; cx++)
    for (let cz = box.z >> 4; cz <= (box.z + box.size - 1) >> 4; cz++) {
      const raw = await anvil.loadRaw(cx, cz);
      assert.ok(raw, `the server saved the chunk ${cx} ${cz}`);
      const chunk = nbt.simplify(raw);
      assert.equal(chunk.isLightOn, 1, `the chunk ${cx} ${cz} is lit`);
      chunks.set(`${cx},${cz}`, new Map(chunk.sections.map((s) => [s.Y, s])));
    }
  await anvil.close();
  return {
    chunks,
    light: readBox(box, (x, y, z) => {
      const sections = chunks.get(`${x >> 4},${z >> 4}`);
      const i = (y & 15) << 8 | (z & 15) << 4 | (x & 15);
      const block = sections.get(y >> 4)?.BlockLight;
      let level = 0;
      if (sky) {
        level = 15;
        for (let s = y >> 4; s < 20; s++) {
          const bytes = sections.get(s)?.SkyLight;
          if (!bytes) continue;
          level = nibble(bytes, s === y >> 4 ? i : i & 255);
          break;
        }
      }
      return packed(block ? nibble(block, i) : 0, level);
    })
  };
}
/** the state id a saved section has at a cell */
const savedState = (() => {
  const Block = h.req('prismarine-block')('1.21.4');
  const BitArray = squidReq('prismarine-chunk/src/pc/common/BitArrayNoSpan');
  const cache = new Map();
  return (sections, x, y, z) => {
    const s = sections.get(y >> 4)?.block_states;
    if (!s) return 0;
    let read = cache.get(s);
    if (!read) {
      const states = s.palette.map((p) => Block.fromProperties(p.Name.replace('minecraft:', ''), p.Properties ?? {}).stateId);
      const bits = Math.max(4, Math.ceil(Math.log2(states.length)));
      const data = states.length > 1 ? BitArray.fromLongArray(s.data, bits, 4096) : undefined;
      cache.set(s, read = (i) => states[data ? data.get(i) : 0]);
    }
    return read((y & 15) << 8 | (z & 15) << 4 | (x & 15));
  };
})();

// ================================================================================================ what the client draws
/**
 * The light the client draws by, without its page: the renderer's own code (the light told by the server, from 1.14; before, its tables
 * and its WebAssembly light engine — a worker there —; the cache it draws from) and the client's (src/lighting/), given what the page
 * gives them: each chunk as it comes, each block the bot is told, each update_light.
 */
const client = await (async () => {
  const renderer = path.dirname(h.req.resolve('minecraft-renderer/package.json'));
  const out = path.join(scratch, 'client.cjs');
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  h.req('esbuild').buildSync({
    stdin: {
      contents: ["minecraft-renderer/src/lighting/tables/lightTablesRuntime", "minecraft-renderer/src/lighting/cache/rendererLightCache", "minecraft-renderer/src/lighting/owner/lightOwnerHost", "minecraft-renderer/src/lighting/owner/clientLightOwner", "minecraft-renderer/src/lighting/owner/serverLightSession",
        "./src/lighting/serverLight", "./src/lighting/olderLight"].map((m) => `export * from '${m}'`).join('\n'),
      resolveDir: tree
    },
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error', external: ['minecraft-data', 'prismarine-chunk*', 'flying-squid*', 'vec3', '*.wasm', '*/wasm_mesher.js']
  });
  // (its packages: the client's)
  const code = { exports: {} };
  new Function('module', 'exports', 'require', fs.readFileSync(out, 'utf8'))(code, code.exports, (m) => h.req(m));
  const wasm = await import(path.join(renderer, 'src/wasm-mesher/runtime-build/wasm_mesher.js'));
  wasm.initSync({ module: fs.readFileSync(path.join(renderer, 'src/wasm-mesher/runtime-build/wasm_mesher_bg.wasm')) });
  return { ...code.exports, JsLightEngine: wasm.JsLightEngine };
})();
function drawnLight(bot, version, { sky }) {
  const data = h.req('minecraft-data')(version);
  const { minY = 0, height = 256 } = data.version['>=']('1.18') ? bot.game : {};
  const publish = data.version['<']('1.14') ? client.lightOlderWorld(bot.world, bot.registry, version) : undefined;
  const cache = new client.RendererLightCache(version);
  cache.setWorldBounds(minY, height);
  // (the worker, lightOwnerWorker.ts: here, each of its messages handled in its turn)
  let engine, atWork = 0;
  const createWorker = (answer) => {
    const handle = (m) => {
      if (!engine && m.type !== 'init') return;
      if (m.type === 'init' || m.type === 'resize') { engine = new client.JsLightEngine(m.worldMinY, m.worldHeight); answer({ type: 'ready' }); }
      else if (m.type === 'setLightTables') { engine.setLightTables(m.emission, m.opacity); engine.setOcclusionTable(m.occupancy); }
      else if (m.type === 'setSkyLightEnabled') engine.setSkyLightEnabled(m.enabled);
      else if (m.type === 'pushEvent') engine.pushEvent(m.event);
      else if (m.type === 'step') for (let remaining = true; remaining;) {
        remaining = engine.step(5);
        answer({ type: 'stepped', remaining, publication: engine.pollCompletedPublication(), stepGeneration: m.stepGeneration, stepId: m.stepId });
      }
    };
    return { postMessage(m) { atWork++; setImmediate(() => { atWork--; if (!stopped) handle(m); }); }, terminate() {} };
  };
  let stopped = false;
  // (gameplay.ts's serverLightWhole)
  const session = new (data.version['>=']('1.14') ? client.ServerLightSession : client.ClientLightOwnerSession)(cache, {
    createWorker, version, worldMinY: minY, worldHeight: height, skyLightEnabled: sky, onFailed: (reason) => { throw new Error(`the client's light engine: ${reason}`); },
    onApplied: ({ workerMessage }) => { if (workerMessage) publish?.(workerMessage.sections); }
  });
  const column = (corner) => {
    const chunk = bot.world.getColumn(corner.x >> 4, corner.z >> 4);
    cache.ingestColumn(corner.x, corner.z, chunk);
    session.ingestColumn({ chunkX: corner.x, chunkZ: corner.z, chunkJson: chunk, version, worldMinY: minY, worldHeight: height, trustedLight: cache.columnLightForOwner(corner.x, corner.z) });
  };
  const changed = (_, block) => { if (block?.position) session.onBlockChange(block.position.x, block.position.y, block.position.z, block.stateId); };
  const told = (packet) => { const light = client.lightOfPacket(packet, bot.world.getColumn(packet.chunkX, packet.chunkZ)); if (light) session.onServerLight(light.x, light.z, light.sections); };
  for (const { chunkX, chunkZ } of bot.world.getColumns()) column({ x: chunkX * 16, z: chunkZ * 16 });
  bot.on('chunkColumnLoad', column);
  bot.on('blockUpdate', changed);
  bot._client.on('update_light', told);
  return {
    /** its work done */
    async settle() { for (let quiet = 0; quiet < 3;) { await sleep(2); quiet = atWork || session.told?.size ? 0 : quiet + 1; } },
    /** as it draws: a section it has no light for is open sky */
    at: (x, y, z) => cache.getRawLight(x, y, z) ?? { block: 0, sky: sky ? 15 : 0 },
    stop() { stopped = true; bot.off('chunkColumnLoad', column); bot.off('blockUpdate', changed); bot._client.off('update_light', told); session.terminate(); engine?.free(); }
  };
}

// ================================================================================================ the two drivers
/** the same draws on both servers */
const randomFrom = (seed) => () => { seed = Math.imul(seed ^ seed >>> 15, 1 | seed); seed ^= seed + Math.imul(seed ^ seed >>> 7, 61 | seed); return ((seed ^ seed >>> 14) >>> 0) / 4294967296; };
/** (Space Squid has no /execute in: its player goes there) */
const inDimension = (name) => (c) => (PLACES[name]?.dimension ? `execute in minecraft:${PLACES[name].dimension} run ${c}` : c);
/** the player's packets, the same to both */
const hands = (bot, actions, wait) => ({
  async dig(p) {
    const location = new Vec3(...p);
    bot._client.write('block_dig', { status: 0, location, face: 1, sequence: ++hands.sequence });
    await wait();
  },
  async use(p, how) { await actions.use(p, how); await wait(); }
});
hands.sequence = 1000;

async function vanillaDriver(server, stage, name, dir) {
  const box = boxOf(name), sub = { the_nether: 'DIM-1/region', the_end: 'DIM1/region' }[PLACES[name]?.dimension] ?? 'region';
  const run = async (c) => { const a = await stage.run(inDimension(name)(c)); if (/Unknown|Incorrect|error|not loaded|Too many/i.test(a)) throw new Error(`${c}: ${a}`); return a; };
  const steps = [], random = randomFrom(7);
  const save = async () => { await sleep(400); await stage.run('save-all flush'); await sleep(150); return savedLight(path.join(dir, 'world', sub), box, !PLACES[name]?.dimension); };
  await run(`forceload add ${box.x} ${box.z} ${box.x + box.size - 1} ${box.z + box.size - 1}`);
  await until('its chunks loaded', async () => /passed/.test(await run(`execute if loaded ${box.x + box.size - 1} 50 ${box.z + box.size - 1}`)), 60000);
  await sleep(2000);
  const d = {
    cmd: run, ticks: async (n) => { for (let i = 0; i < n; i++) await stage.step(); },
    stand: async (x, y, z) => { await run(`tp Testeur ${x} ${y} ${z}`); await sleep(300); },
    hold: async (item) => { await run(`give Testeur ${item}`); await sleep(200); },
    ...hands(stage.bot, stage.actions, () => sleep(250)),
    async scatter(n) {
      for (let i = 0; i < n; i++) await run(`setblock ${Math.floor(random() * 32)} ${LOW + Math.floor(random() * 40)} ${Math.floor(random() * 32)} ${SCATTERED[Math.floor(random() * SCATTERED.length)]}`);
      const { chunks } = await save();
      // (as the server has them, whatever became of each: a stair turned to its neighbours, a farmland trodden)
      const states = [];
      for (let y = LOW; y < LOW + 40; y++) for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) states.push(savedState(chunks.get(`${x >> 4},${z >> 4}`), x, y, z));
      steps.push({ blocks: Buffer.from(Uint16Array.from(states).buffer) });
    },
    async see(label) { steps.push({ label, light: (await save()).light }); process.stderr.write(`  ${name}: ${label}\n`); }
  };
  return { d, steps };
}

function squidDriver(stage, name, recorded) {
  const box = boxOf(name), { serv, player, bot, actions } = stage;
  const world = { the_nether: serv.netherworld, the_end: serv.endworld }[PLACES[name]?.dimension] ?? serv.overworld;
  const failures = [];
  const wait = async () => { await sleep(20); await stage.tick(); await sleep(20); };
  let at = 0;
  const blockAt = ([x, y, z]) => mcData.blocksByStateId[world.getLoadedColumn(x >> 4, z >> 4)?.getBlockStateId(new Vec3(x & 15, y, z & 15))]?.name;
  const d = {
    cmd: async (c) => { const a = await useCommand(serv, player, c); if (a?.error && !/\.(fill|setblock)\.failed$/.test(a.error)) throw new Error(`${c}: ${a.error}`); }, // (nothing to change: an answer)
    ticks: async (n) => { for (let i = 0; i < n; i++) await stage.tick(); },
    stand: (x, y, z) => player.teleport(new Vec3(x, y, z)),
    hold: (item) => d.cmd(`give Testeur ${item}`),
    ...hands(bot, actions, wait),
    async scatter() {
      const states = new Uint16Array(new Uint8Array(recorded[at++].blocks).buffer);
      let i = 0;
      for (let y = LOW; y < LOW + 40; y++) for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) stage.L.setBlock(new Vec3(x, y, z), states[i++], serv.redstone.FLAGS.CLIENTS | serv.redstone.FLAGS.KNOWN_SHAPE);
    },
    async see(label) {
      await stage.tick();
      const want = recorded[at++];
      assert.equal(want?.label, label, 'the traces are this script\'s (--vanilla records them again)');
      const pos = (x, y, z) => new Vec3(x, y, z);
      const got = readBox(box, (x, y, z) => packed(serv.light.blockLight(world, pos(x, y, z)), serv.light.skyLight(world, pos(x, y, z))));
      const wrong = difference(box, got, want.light, blockAt);
      if (wrong) failures.push(`${name}, ${label}: ${wrong}`);
      // (and what the player's client was told)
      await sleep(10);
      const l = new Vec3(0, 0, 0);
      const told = readBox(box, (x, y, z) => { const c = bot.world.getColumn(x >> 4, z >> 4); l.set(x & 15, y, z & 15); return packed(c.getBlockLight(l), c.getSkyLight(l)); });
      const untold = difference(box, told, got, blockAt);
      if (untold) failures.push(`${name}, ${label}: the client's differs from the server's: ${untold}`);
      await stage.drawn.settle();
      const undrawn = difference(box, readBox(box, (x, y, z) => { const { block, sky } = stage.drawn.at(x, y, z); return packed(block, sky); }), got, blockAt);
      if (undrawn) failures.push(`${name}, ${label}: drawn otherwise than the server's: ${undrawn}`);
    }
  };
  return { d, failures };
}

// ================================================================================================ what no trace shows
const worldgen = () => ({ workers: 0, zipBuffers: [{ name: 'worldgen.zip', data: fs.readFileSync(path.join(tree, 'generated/mc-worldgen-data.zip')) }] });
/** the game's default superflat world, and one of nothing */
const FLAT = { layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:dirt', height: 2 }, { block: 'minecraft:grass_block', height: 1 }], biome: 'minecraft:plains', features: false, lakes: false, structure_overrides: [] };
const VOID = { layers: [{ block: 'minecraft:air', height: 1 }], biome: 'minecraft:the_void', features: false, lakes: false, structure_overrides: [] };
const flatOptions = (flat) => ({ generation: { name: 'default', options: { ...worldgen(), flat, structures: false, seed: 1 } } });

const engineFor = (version, { minY, height, sky }) => {
  const data = h.req('minecraft-data')(version), atLeast = data.version['>='];
  const BitArray = squidReq(`prismarine-chunk/src/pc/common/BitArray${atLeast('1.16') ? 'NoSpan' : ''}`);
  return new LightEngine({ table: createTable(data), store: createStore({ form: lightOf(atLeast), BitArray, minY, height }), sky });
};
/** a world's loaded light against its blocks', worked out again from nothing; `read(cx, cz)`: another copy of its columns too (a client's) */
function assertLit(serv, world, version, what, read) {
  serv.light.update();
  const Chunk = squidReq('prismarine-chunk')(version);
  const minY = world.min_y ?? 0, height = world.height ?? 256;
  const fresh = engineFor(version, { minY, height, sky: world.environment === 'normal' });
  const columns = Object.entries(world.columns).map(([key, column]) => [...key.split(',').map(Number), column]);
  for (const [cx, cz, column] of columns) fresh.add(cx, cz, Chunk.fromJson(column.toJson()));
  const l = new Vec3(0, 0, 0), p = new Vec3(0, 0, 0);
  let compared = 0;
  for (const [cx, cz] of columns) {
    // (an edge of what is loaded keeps the light its neighbours gave it before)
    if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => !world.getLoadedColumn(cx + dx, cz + dz))) continue;
    const other = read?.(cx, cz);
    for (let y = minY; y < Math.min(minY + height, 90); y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) {
      p.set(cx * 16 + x, y, cz * 16 + z);
      const got = [serv.light.blockLight(world, p), serv.light.skyLight(world, p)];
      const want = [fresh.get(0, p.x, y, p.z), fresh.get(1, p.x, y, p.z)];
      if (got[0] !== want[0] || got[1] !== want[1]) assert.fail(`${what}: at ${p} block and sky ${got}, its blocks give ${want}`);
      if (other) {
        l.set(x, y, z);
        const told = [other.getBlockLight(l), other.getSkyLight(l)];
        if (told[0] !== got[0] || told[1] !== got[1]) assert.fail(`${what}: at ${p} the client has block and sky ${told}, the server ${got}`);
      }
      compared++;
    }
  }
  assert.ok(compared > 100000, `${what}: ${compared} blocks compared`);
}

/** a version single player offers: a hole, a lamp, a roof of water; told, drawn, saved, read again, and a guest's */
async function played(version) {
  const data = h.req('minecraft-data')(version);
  const state = (name) => (data.version['>=']('1.13') ? data.blocksByName[name].defaultState : data.blocksByName[name].id << 4);
  const dir = path.join(scratch, `v${version}`), options = { version, gameMode: 1, 'view-distance': 2, 'max-players': 2, savingInterval: false };
  let s = await h.start(dir, options);
  // (before 1.14 the client's own engine lights what changes: its light is the bot's world's too)
  const drawn = drawnLight(s.bot, version, { sky: true });
  const y = s.player.position.floored().y - 1, set = (x, dy, z, name) => s.serv.setBlock(s.serv.overworld, new Vec3(x, y + dy, z), name ? state(name) : 0);
  for (const [x, dy] of [[14, 0], [14, -1], [15, -1], [16, -1], [17, -1]]) await set(x, dy, 8);
  await set(16, 1, 2, 'glowstone');
  // (high in a section of air alone, and gone again: light where there is no block)
  await set(15, 24, 15, 'glowstone');
  await set(15, 40, 0, 'glowstone');
  await set(15, 40, 0);
  // (the first block of a section of air alone, and one that changes nothing for the light: it stays under the open sky)
  await set(3, 56, 3, 'glass');
  for (let x = 4; x < 10; x++) for (let z = 4; z < 10; z++) await set(x, 3, z, 'water');
  s.serv.emit('tick', 0.05, ++s.serv.tickCount);
  await sleep(150);
  await drawn.settle();
  assertLit(s.serv, s.serv.overworld, version, `${version}, played`, (x, z) => s.bot.world.getColumn(x, z));
  for (let dy = -3; dy < 60; dy++) for (let x = 0; x < 32; x++) for (let z = 0; z < 16; z++) {
    const p = new Vec3(x, y + dy, z), { block, sky } = drawn.at(x, y + dy, z);
    assert.deepEqual([block, sky], [s.serv.light.blockLight(s.serv.overworld, p), s.serv.light.skyLight(s.serv.overworld, p)], `${version}: the light drawn at ${p}, block and sky`);
  }
  drawn.stop();
  const lamp = new Vec3(18, y + 1, 2);
  assert.equal(s.serv.light.blockLight(s.serv.overworld, lamp), 13);
  // (a guest gets the chunks as they are: before 1.14 their light is in them)
  const { bot: guest } = await s.join('Invite');
  await until(`${version}: the guest's chunks`, () => guest.world?.getColumn(1, 0) && guest.world.getColumn(0, 0), 15000);
  assertLit(s.serv, s.serv.overworld, version, `${version}, a guest`, (x, z) => (Math.abs(x) < 2 && Math.abs(z) < 2 ? guest.world.getColumn(x, z) : undefined));
  guest.end();
  // (a hole dug as the world is saved, before the tick that would light it)
  await set(10, 0, 12);
  await s.serv.saveEverything();
  await s.stop();
  s = await h.start(dir, options);
  assert.equal(s.serv.overworld.getLoadedColumn(0, 0).lit, true);
  assertLit(s.serv, s.serv.overworld, version, `${version}, opened again`, (x, z) => s.bot.world.getColumn(x, z));
  assert.equal(s.bot.world.getBlockLight(lamp), 13, `${version}: the lamp's light for the player too`);
  await s.stop();
}
const VERSIONS = ['1.8.8', '1.12.2', '1.13.2', '1.16.5', '1.17.1', '1.20.4', '1.21.4'];

const EXTRAS = {
  // (each version by its name)
  ...Object.fromEntries(VERSIONS.map((version) => [version, () => played(version)])),
  /** a world of before the light engine: its chunks without the mark of a right light, their sky and block light as its generator left them */
  async repair() {
    const dir = path.join(scratch, 'repair');
    const at = new Vec3(3, -62, 3);
    let s = await h.start(dir, { gameMode: 1, ...flatOptions(FLAT), savingInterval: false });
    for (let y = -61; y >= -63; y--) await s.serv.setBlock(s.serv.overworld, new Vec3(3, y, 3), 0);
    await s.serv.setBlock(s.serv.overworld, new Vec3(12, -60, 3), mcData.blocksByName.glowstone.defaultState);
    // (as it was saved then)
    const column = s.serv.overworld.getLoadedColumn(0, 0), BitArray = squidReq('prismarine-chunk/src/pc/common/BitArrayNoSpan');
    const dark = new BitArray({ bitsPerValue: 4, capacity: 4096 });
    s.serv.light.update();
    column.skyLightSections[1] = dark;
    column.blockLightSections[1] = dark;
    for (const c of Object.values(s.serv.overworld.columns)) c.lit = false;
    await s.serv.saveEverything();
    await s.stop();
    const open = async () => {
      const lit = [];
      const opened = await h.start(dir, { gameMode: 1, 'view-distance': 3, generation: { name: 'default', options: worldgen() }, savingInterval: false }, (serv) => {
        const { columnLoaded } = serv.light;
        serv.light.columnLoaded = (world, x, z, c) => { const again = columnLoaded(world, x, z, c); if (again) lit.push([x, z]); return again; };
      });
      return { ...opened, lit };
    };
    s = await open();
    assert.ok(s.lit.some(([x, z]) => x === 0 && z === 0), 'the dug chunk is lit again as it is loaded');
    assert.deepEqual([s.serv.light.skyLight(s.serv.overworld, at), s.bot.world.getSkyLight(at), s.bot.world.getBlockLight(new Vec3(10, -60, 3))], [15, 15, 13], 'its hole open to the sky, its lamp shining, for its player too');
    assertLit(s.serv, s.serv.overworld, '1.21.4', 'a repaired world', (x, z) => s.bot.world.getColumn(x, z));
    await s.serv.saveEverything();
    await s.stop();
    // (both lights of every section saved: the releases before r23 take one left out for the open sky's, or for none)
    const anvil = new (squidReq('prismarine-provider-anvil').Anvil('1.21.4'))(path.join(dir, 'region'));
    const { sections } = squidReq('prismarine-nbt').simplify(await anvil.loadRaw(0, 0));
    await anvil.close();
    assert.deepEqual([sections.length, sections.every((q) => q.BlockLight?.length === 2048 && q.SkyLight?.length === 2048)], [24, true], 'each section saved with its light');
    s = await open();
    assert.deepEqual(s.lit.filter(([x, z]) => Math.abs(x) < 2 && Math.abs(z) < 2), [], 'once only: the next time its light is taken as saved');
    assert.equal(s.serv.light.skyLight(s.serv.overworld, at), 15);
    await s.stop();
  },
  /** TNT's crater, by the game's rays: whatever it took; a furnace that lights and goes out */
  async explosion() {
    const s = await squidStage(h, path.join(scratch, 'explosion'), flatOptions(FLAT));
    await s.cmd(`fill 0 ${LOW} 0 31 ${TOP} 31 dirt`);
    await s.cmd(`setblock ${M} ${TOP - 1} ${M} tnt`);
    await s.cmd(`setblock ${M} ${TOP} ${M} air`);
    await s.cmd(`setblock ${M + 1} ${TOP - 1} ${M} redstone_block`);
    for (let i = 0; i < 90; i++) await s.tick();
    assert.equal(s.state([M, TOP - 1, M]), 'air', 'it exploded');
    assertLit(s.serv, s.serv.overworld, '1.21.4', 'a crater', (x, z) => s.bot.world.getColumn(x, z));
    await s.stop();
  },
  /** the generator's light (minecraft-worldgen, in its workers), its blocks' shapes mended: a snowy forest, as its blocks give it */
  async terrain() {
    const generate = h.lib('worldGenerations/noise')({ version: '1.21.4', seed: '5', biome: 'minecraft:snowy_taiga', ...worldgen(), dimension: 'overworld', minY: -64, worldHeight: 384 });
    const Chunk = squidReq('prismarine-chunk')('1.21.4'), world = { minY: -64, height: 384, sky: true };
    const trusted = engineFor('1.21.4', world), fresh = engineFor('1.21.4', world);
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) {
      const column = await generate(x, z);
      assert.equal(column.lit, 'cubes');
      fresh.add(x, z, Chunk.fromJson(column.toJson()));
      trusted.add(x, z, column, { lit: column.lit });
    }
    for (const channel of [0, 1]) for (let y = -64; y < 160; y++) for (let x = 16; x < 48; x++) for (let z = 16; z < 48; z++)
      assert.equal(trusted.get(channel, x, y, z), fresh.get(channel, x, y, z), `${['block', 'sky'][channel]} light at ${x} ${y} ${z}`);
  },
  /** a lamp put out beside chunks that are not loaded, which its light was saved in: they come back dark, whichever comes first */
  async away() {
    const Chunk = squidReq('prismarine-chunk')('1.21.4'), { stone, redstone_lamp: lamp } = mcData.blocksByName;
    for (const order of [[[2, 1], [2, 0], [3, 1]], [[3, 1], [2, 0], [2, 1]]]) {
      const engine = engineFor('1.21.4', { minY: -64, height: 384, sky: true }), columns = new Map();
      const load = (x, z, lit) => engine.add(x, z, columns.get(`${x},${z}`), { lit });
      // (a floor of air a block high in the rock, the lamp at a corner of four chunks)
      for (let x = 0; x < 5; x++) for (let z = 0; z < 3; z++) {
        const column = new Chunk({ minY: -64, worldHeight: 384 });
        for (let y = -64; y < -40; y++) for (let i = 0; i < 256; i++) if (y !== -58) column.setBlockStateId(new Vec3(i & 15, y, i >> 4), stone.defaultState);
        columns.set(`${x},${z}`, column);
        load(x, z, false);
      }
      const at = new Vec3(15, -58, 0);
      columns.get('1,1').setBlockStateId(at, lamp.minStateId);
      engine.update();
      assert.deepEqual([engine.get(0, 32, -58, 16), engine.get(0, 40, -58, 14)], [14, 4]);
      for (const [x, z] of order) { engine.remove(x, z); columns.set(`${x},${z}`, Chunk.fromJson(columns.get(`${x},${z}`).toJson())); }
      columns.get('1,1').setBlockStateId(at, 0);
      engine.update();
      for (const [x, z] of order) load(x, z, true);
      for (let x = 16; x < 64; x++) for (let z = 0; z < 48; z++) assert.equal(engine.get(0, x, -58, z), 0, `no light left at ${x} ${z}, loaded ${order.join(' ')}`);
    }
  },
  /** each version's states beside the 1.21.4 ones: a few whose light is known, the older ones' own */
  async blocks() {
    const light = (version, name, props = {}) => {
      const data = h.req('minecraft-data')(version), table = createTable(data);
      const flat = data.version['>=']('1.13');
      const Block = flat && h.req('prismarine-block')(version);
      const k = table.kindOf[flat ? Block.fromProperties(name, { ...Block.fromStateId(data.blocksByName[name].defaultState, 0).getProperties(), ...props }, 0).stateId : data.blocksByName[name].id << 4];
      return [table.emission[k], table.takes[k], table.shape[k] > 0];
    };
    assert.deepEqual([light('1.21.4', 'redstone_lamp', { lit: true }), light('1.21.4', 'oak_stairs'), light('1.21.4', 'candle', { candles: 3, lit: true }), light('1.21.4', 'enchanting_table'),
      light('1.21.4', 'copper_grate', { waterlogged: true }), light('1.21.4', 'iron_bars', { waterlogged: true })],
    [[15, 15, false], [0, 0, true], [9, 0, false], [7, 0, true], [0, 0, false], [0, 1, false]]);
    assert.deepEqual([light('1.16.5', 'grass_path'), light('1.16.5', 'enchanting_table'), light('1.13.2', 'oak_stairs'), light('1.13.2', 'water'), light('1.12.2', 'water'), light('1.12.2', 'oak_stairs'), light('1.8.8', 'glowstone')],
      [[0, 0, true], [0, 0, true], [0, 15, false], [0, 1, false], [0, 3, false], [0, 15, false], [15, 1, false]]);
  }
};

// ================================================================================================
const readTraces = () => {
  if (!fs.existsSync(TRACES)) return {};
  const { scenarios } = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
  return Object.fromEntries(Object.entries(scenarios).map(([name, { steps, data }]) => {
    const all = zlib.brotliDecompressSync(Buffer.from(data, 'base64'), { params: { [zlib.constants.BROTLI_DECODER_PARAM_LARGE_WINDOW]: 1 } });
    let at = 0;
    const cells = cellsOf(boxOf(name));
    return [name, steps.map((label) => { const length = label === null ? 32 * 32 * 40 * 2 : cells; const part = all.subarray(at, at += length); return label === null ? { blocks: part } : { label, light: part }; })];
  }));
};
const writeTraces = (all) => {
  const pack = (steps) => zlib.brotliCompressSync(Buffer.concat(steps.map((s) => s.light ?? s.blocks)), { params: { [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).toString('base64');
  const scenarios = Object.fromEntries(Object.entries(all).map(([name, steps]) => [name, { steps: steps.map((s) => s.label ?? null), data: pack(steps) }]));
  fs.writeFileSync(TRACES, `${JSON.stringify({ version: '1.21.4', recorded: 'by squid-light-check.mjs --vanilla: both lights of each block of a box, as a vanilla 1.21.4 server saved them after each step (block << 4 | sky; y, z, x; a null step: the blocks\' states, 16 bits each)', scenarios }, null, 1)}\n`);
};

async function record(names) {
  const port = Number(arg('--port') ?? 26201), recorded = readTraces();
  for (const world of ['flat', 'void']) {
    const mine = names.filter((n) => (PLACES[n]?.world ?? 'flat') === world);
    if (!mine.length) continue;
    const dir = path.join(scratch, `vanilla-${world}`);
    const server = await vanillaServer({ dir, port, properties: { 'generator-settings': JSON.stringify(world === 'void' ? VOID : FLAT), 'level-seed': 1, 'view-distance': 5 } });
    try {
      const stage = await vanillaStage(h, server, h.req('prismarine-registry')('1.21.4'));
      for (const name of mine) {
        const { d, steps } = await vanillaDriver(server, stage, name, dir);
        await SCENARIOS[name](d);
        recorded[name] = steps;
      }
      await stage.stop();
    } finally { await server.stopServer(); }
  }
  writeTraces(recorded);
}

/** the whole check, in four processes at once */
const SHARES = [['digging', 'lights', 'fills', 'pistons', 'nether', 'end', 'voidWorld'], ['through', 'roofs', 'everything', '1.21.4', '1.20.4'], ['1.8.8', '1.12.2', '1.17.1'], ['1.13.2', '1.16.5', 'repair', 'explosion', 'terrain', 'away', 'blocks']];
async function all() {
  assert.deepEqual(SHARES.flat().sort(), [...Object.keys(SCENARIOS), ...Object.keys(EXTRAS)].sort(), 'each scenario in a share');
  const t0 = Date.now();
  const codes = await Promise.all(SHARES.map((share) => new Promise((done) => {
    spawn(process.execPath, [fileURLToPath(import.meta.url), ...args, '--only', share.join()], { stdio: 'inherit' }).on('close', done);
  })));
  assert.deepEqual(codes.map((code, i) => code && SHARES[i].join()).filter(Boolean), [], 'the shares that failed (above)');
  process.stderr.write(`${((Date.now() - t0) / 1000).toFixed(0)} s in all\n`);
}

async function main() {
  const only = arg('--only')?.split(',');
  if (!only && !args.includes('--vanilla')) return all();
  const names = Object.keys(SCENARIOS).filter((n) => !only || only.includes(n));
  if (args.includes('--vanilla')) return record(names);
  const recorded = readTraces(), failures = [], t0 = Date.now();
  for (const world of ['flat', 'void']) {
    const mine = names.filter((n) => (PLACES[n]?.world ?? 'flat') === world);
    if (!mine.length) continue;
    const stage = await squidStage(h, path.join(scratch, world), { ...flatOptions(world === 'void' ? VOID : FLAT), 'view-distance': 5 });
    for (const name of mine) {
      const box = boxOf(name);
      const of = { the_nether: stage.serv.netherworld, the_end: stage.serv.endworld }[PLACES[name]?.dimension] ?? stage.serv.overworld;
      for (let cx = (box.x >> 4) - 1; cx <= ((box.x + box.size - 1) >> 4) + 1; cx++) for (let cz = (box.z >> 4) - 1; cz <= ((box.z + box.size - 1) >> 4) + 1; cz++) await of.getColumn(cx, cz);
      if (of !== stage.player.world) await stage.player.changeWorld(of, { dimension: of.dimensionId, position: new Vec3(box.x + 8, 100, box.z + 8) });
      const { d, failures: wrong } = squidDriver(stage, name, recorded[name] ?? []);
      const corners = [box.x, box.x + box.size - 1].flatMap((x) => [box.z, box.z + box.size - 1].map((z) => [x >> 4, z >> 4]));
      await until('the player\'s chunks', () => corners.every(([x, z]) => stage.bot.world.getColumn(x, z)), 20000);
      // (its chunks as the server has them: what was done to the stage told)
      await stage.tick();
      await sleep(200);
      stage.drawn = drawnLight(stage.bot, '1.21.4', { sky: !PLACES[name]?.dimension });
      await SCENARIOS[name](d);
      stage.drawn.stop();
      failures.push(...wrong);
      if (wrong.length) process.stderr.write(`${wrong.join('\n')}\n`);
      process.stderr.write(`${name}: ${wrong.length ? `DIFFERS (${wrong.length})` : 'as vanilla'} (${recorded[name].filter((s) => s.light).length} times ${cellsOf(box)} blocks)\n`);
    }
    failures.push(...stage.errors);
    await stage.stop();
  }
  for (const [name, extra] of Object.entries(EXTRAS)) {
    if (only && !only.includes(name)) continue;
    await extra().then(() => process.stderr.write(`${name}: passed\n`), (e) => { failures.push(`${name}: ${e.message}`); process.stderr.write(`${name}: FAILED\n`); });
  }
  assert.deepEqual(failures, [], `Space Squid's light is not the game's:\n${failures.join('\n')}`);
  process.stderr.write(`${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write(args.includes('--vanilla') ? 'recorded\n' : 'squid-light-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-light-check FAILED: ${err?.stack ?? err}\n(kept in ${scratch})\n`);
  process.exit(1);
});
