// What the checks of the browser's single player against the game (squid-redstone-check.mjs, squid-minecart-check.mjs)
// share of the game's side: a scratch vanilla 1.21.4 server with its remote console, and the player's packets as a client
// sends them, the same to both servers.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';
import { sleep, until } from './squid-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
/** a scenario's floor: stone, 32 × 128 blocks from 0 0 */
export const FLOOR_Y = 10;

/** a block's state as text, its properties in the alphabet's order */
export const stateString = (name, props) => `${name}${Object.keys(props).length ? `[${Object.entries(props).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join(',')}]` : ''}`;

/** A command as the player types it; one the game refuses in its own words (a /fill with nothing to fill: an error, as the
 * vanilla server's FillCommand) is an answer, as RCON gives the vanilla server's — not a failure of the check */
export const useCommand = (serv, player, c) => serv.commands.use(c, { player }, true).catch((err) => {
  if (!err?.userError) throw err;
  return { error: err.message };
});

/** The player's actions as its client sends them, the same on both servers: its look, then use_item_on (a block used,
 * or the held item placed against it); each done when the server acknowledges it (its sequence) */
export const playerActions = (bot, Vec3) => {
  let sequence = 0, last = 0;
  const flags = { onGround: false, hasHorizontalCollision: false };
  let yaw = 0, pitch = 0;
  // (the physics plugin's part kept: a teleport confirmed and the place it gives sent back, as the game's client does —
  // until it is, a server ignores the player's moves and uses)
  bot._client.on('position', (packet) => {
    bot._client.write('teleport_confirm', { teleportId: packet.teleportId });
    bot._client.write('position_look', { x: packet.x, y: packet.y, z: packet.z, yaw, pitch, flags });
    if (bot.entity) bot.entity.position = new Vec3(packet.x, packet.y, packet.z);
  });
  const look = (toYaw, toPitch) => { yaw = toYaw; pitch = toPitch; bot._client.write('look', { yaw, pitch, flags }); };
  return {
    look,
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
export const openedWindow = (bot) => {
  let id = 0;
  bot._client.on('open_window', (packet) => { id = packet.windowId; });
  return () => id;
};

/** RCON (the game's remote console): a command, its answer */
export const rconClient = async (port, password) => {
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

/** A scratch vanilla 1.21.4 server (lock.json client.redstoneTables.server: official-server.mjs) in `dir` on 127.0.0.1:<port>,
 * RCON on <port>+1, 1 GB of heap at most: { rcon, stopServer, log, pid }; stopped with this process at the latest */
export async function vanillaServer(port, dir) {
  const pin = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.redstoneTables;
  const { classpath, javaMajor } = officialServer(pin.version, { server: pin.server, javaMajor: pin.javaMajor });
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

// ------------------------------------------------------------------------------------------------ the same stage on both
/** Space Squid in memory (squid-harness.mjs), stepped by hand (its tick interval stopped), as the vanilla stage below: the
 * day, the weather and the random ticks held, a floor of stone, the player beside it */
export async function squidStage(h, world, options = {}) {
  const { Vec3 } = h.req('vec3');
  // (every scenario's place ticking, as the vanilla server's chunks are forced to: within the simulation distance)
  const { serv, bot, player, stop } = await h.start(world, { gameMode: 1, 'view-distance': 4, 'simulation-distance': 12, ...options });
  serv.stopTickInterval();
  const engine = serv.redstone;
  if (!engine) throw new Error('Space Squid runs no redstone (serv.redstone)');
  const S = engine.states;
  const L = engine.level(player.world);
  const errors = [];
  serv.warn = (m) => errors.push(String(m));
  const cmd = (c) => useCommand(serv, player, c);
  for (const [rule, value] of [['advance_time', false], ['advance_weather', false], ['random_tick_speed', 0], ['spawn_mobs', false]])
    serv.setGameRule?.(rule, value);
  serv.setTime?.(6000);
  await cmd(`fill 0 ${FLOOR_Y} 0 31 ${FLOOR_Y} 127 stone`);
  await player.teleport(new Vec3(-2, FLOOR_Y + 1, 0));
  return {
    serv, bot, player, engine, S, L, errors, cmd, stop, actions: playerActions(bot, Vec3), windowId: openedWindow(bot),
    state: (p) => { const s = L.getBlockState(new Vec3(...p)); return stateString(S.name(s), S.props(s)); },
    async tick() { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(0); }
  };
}

/** The vanilla server's: its player joined, the game frozen (`step`: a tick), its chunks forced to tick */
export async function vanillaStage(h, server, registry) {
  const { Vec3 } = h.req('vec3');
  const run = (c) => server.rcon.run(c);
  const bot = h.mineflayer.createBot({ host: '127.0.0.1', port: server.port, username: 'Testeur', version: '1.21.4', auth: 'offline', plugins: { physics: false } });
  bot.lookAt = async () => {};
  const actions = playerActions(bot, Vec3);
  const windowId = openedWindow(bot);
  await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
  await run('tick freeze');
  for (const c of ['gamerule randomTickSpeed 0', 'gamerule doDaylightCycle false', 'gamerule doWeatherCycle false', 'weather clear',
    'gamerule doMobSpawning false', 'gamerule doTileDrops true', 'time set 6000', 'forceload add 0 0 31 127', `fill 0 ${FLOOR_Y} 0 31 ${FLOOR_Y} 127 stone`, 'gamemode creative Testeur'])
    await run(c);
  await run(`tp Testeur -2 ${FLOOR_Y + 1} 0`);
  await sleep(300);
  // (every forced chunk ticking before the scenario: a tick scheduled in a chunk still being loaded is dropped — an observer
  // set by a command would not see itself being set)
  for (let z = 0; z < 128; z += 16)
    for (const x of [0, 16]) await until(`the chunk at ${x} ${z} loaded`, async () => /passed/.test(await run(`execute if loaded ${x} ${FLOOR_Y} ${z}`)), 30000);
  const gameTime = async () => Number(/(-?\d+)/.exec(await run('time query gametime'))[1]);
  const step = async () => {
    const before = await gameTime();
    await run('tick step 1');
    await until('a tick stepped', async () => (await gameTime()) > before, 5000);
  };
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
  const stop = async () => {
    await run(`fill 0 ${FLOOR_Y + 1} 0 31 ${FLOOR_Y + 5} 127 air`);
    await run('kill @e[type=!player]');
    bot.end();
    await sleep(200);
  };
  return { run, bot, actions, windowId, gameTime, step, readState, stop };
}
