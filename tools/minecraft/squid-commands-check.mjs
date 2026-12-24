#!/usr/bin/env node
// The browser's single player commands (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/commands/)
// against the game's own: the lines of squid-commands-list.txt — each command's successes, refusals and syntax errors,
// selectors, coordinates, block and item arguments, the values of an item's components (what is refused of them, what is
// saved; written, read back and sent), suggestions, command blocks — typed one after the other by a
// player, and everything the player is told by each (the chat's components: keys, arguments, colours, hover and click
// events; titles, sounds, particles, suggestions), what they hold and where they are, equal to what a vanilla 1.21.4
// server answered the same player (squid-commands-traces.json, recorded with --vanilla). The command tree sent
// (declare_commands) is that server's, reduced to the commands Space Squid has. Then what a trace does not show (extras):
// /enchant over every enchantment and every item against the game's data files (lib/commands/tables.json, itself checked
// by tools/minecraft/command-tables.mjs), the other versions, the commands the game does not have, a world without cheats,
// a stack that cannot be written.
//   node tools/minecraft/squid-commands-check.mjs <client tree> [--squid <copy>] [--only trace|extras] [--version <v>] [--print]
//   node tools/minecraft/squid-commands-check.mjs <client tree> --vanilla [--port 26201]   records the traces: a scratch
//     vanilla 1.21.4 server (vanilla-server.mjs) on 127.0.0.1:<port>, its remote console on <port>+1
// --squid: an editable copy of the dependency (dev.sh dep-patch) run in place of the installed one; --print: every
// difference, not the first 40.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSquid, sleep, until } from './squid-harness.mjs';
import { vanillaServer } from './vanilla-server.mjs';
import { serverData } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--port', '--only', '--version'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-commands-traces.json');
const LIST = path.join(here, 'squid-commands-list.txt');
const scratch = `/tmp/orthros-scratch/squid-commands-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid') });
const { Vec3 } = h.req('vec3');
const nbt = h.req('prismarine-nbt');
const snbt = h.lib('snbt.js');
const VERSION = '1.21.4';
const SEED = 20261222;

/** the lines of the list: { line, kind: 'command' | 'suggest' | 'do', who } */
const lines = fs.readFileSync(LIST, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((line) => {
  if (line.startsWith('? ')) return { line, kind: 'suggest', text: line.slice(2) };
  if (line.startsWith('!')) return { line, kind: 'do', text: line.slice(1) };
  if (line.startsWith('=')) return { line, kind: 'component', text: line.slice(1) };
  if (line.startsWith('@2 ')) return { line, kind: 'command', text: line.slice(3), who: 1 };
  return { line, kind: 'command', text: line, who: 0 };
});

// ------------------------------------------------------------------------------------------ what a client is told
/** a component of the network (NBT) as plain JSON: NbtOps' wrapped list elements ({ "": value }) given back */
const plain = (tag) => {
  if (tag === null || tag === undefined) return tag;
  if (typeof tag === 'object' && 'type' in tag && 'value' in tag && typeof tag.type === 'string') return plainNbt(tag);
  return tag;
};
const plainNbt = ({ type, value }) => {
  switch (type) {
    case 'compound': {
      const keys = Object.keys(value);
      if (keys.length === 1 && keys[0] === '') return plainNbt(value['']);
      return Object.fromEntries(keys.sort().map((k) => [k, plainNbt(value[k])]));
    }
    case 'list': return value.value.map((v) => plainNbt({ type: value.type, value: v }));
    case 'long': return Number((BigInt(value[0]) << 32n) | BigInt(value[1] >>> 0));
    // (the numbers' types kept: a float is not an int to who reads it)
    case 'float': return `${Number(Math.fround(value).toPrecision(7))}f`;
    case 'double': return `${value}d`;
    case 'byte': case 'short': return `${value}${type[0]}`;
    case 'intArray': case 'byteArray': case 'longArray': return [...value];
    default: return value;
  }
};
/** the same whatever run it is: a mob's UUID, the time of day of a command block's line */
const masked = (v, players) => JSON.parse(JSON.stringify(v), (k, x) => {
  if (k === 'id' && Array.isArray(x) && x.length === 4) return players.get(x.map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')) ?? '<uuid>';
  if (typeof x !== 'string') return x;
  return x.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (u) => players.get(u) ?? '<uuid>').replace(/^\[\d\d:\d\d:\d\d\] /, '[time] ');
});

/** a protocol client of the server (vanilla's or Space Squid's) that notes everything it is told */
const listen = (bot, players, chatTypes = []) => {
  const client = bot._client;
  const heard = [];
  const note = (entry) => { heard.push(masked(entry, players)); };
  const state = { pos: undefined, xp: [0, 0, 0], health: [bot.health ?? 20, bot.food ?? 20], effects: {} };
  const component = (c) => plain(typeof c === 'string' ? JSON.parse(c) : c);
  const chatType = (type) => {
    const id = typeof type === 'object' ? type.chatType ?? type.registryIndex ?? type : type;
    return chatTypes[id] ?? id;
  };
  client.on('registry_data', (p) => { if (p.id === 'minecraft:chat_type') chatTypes = p.entries.map((e) => e.key.replace('minecraft:', '')); });
  client.on('error', (e) => process.stderr.write(`${bot.username}: ${e?.stack ?? e}\n`));
  client.on('end', (r) => process.stderr.write(`${bot.username} left: ${r}\n`));
  client.on('kick_disconnect', (p) => note({ kicked: component(p.reason) }));
  client.on('system_chat', (p) => note({ [p.isActionBar ? 'bar' : 'chat']: component(p.content) }));
  client.on('player_chat', (p) => note({ said: p.unsignedChatContent ? component(p.unsignedChatContent) : p.plainMessage, plain: p.plainMessage, as: chatType(p.type), by: component(p.networkName), ...(p.networkTargetName ? { to: component(p.networkTargetName) } : {}) }));
  client.on('profileless_chat', (p) => note({ said: component(p.message), as: chatType(p.type), by: component(p.name), ...(p.target ? { to: component(p.target) } : {}) }));
  client.on('set_title_text', (p) => note({ title: component(p.text) }));
  client.on('set_title_subtitle', (p) => note({ subtitle: component(p.text) }));
  client.on('action_bar', (p) => note({ bar: component(p.text) }));
  client.on('set_title_time', (p) => note({ times: [p.fadeIn, p.stay, p.fadeOut] }));
  client.on('clear_titles', (p) => note({ titles: p.reset ? 'reset' : 'clear' }));
  client.on('sound_effect', (p) => {
    const name = p.sound?.data?.soundName;
    if (name && bot.commandTyped?.startsWith('playsound')) note({ sound: String(name).replace('minecraft:', ''), at: [p.x, p.y, p.z], volume: Number(p.volume.toFixed(4)), pitch: Number(p.pitch.toFixed(4)), source: p.soundCategory });
  });
  client.on('world_particles', (p) => {
    if (bot.commandTyped?.startsWith('particle')) note({ particle: p.particle.type, data: plain(p.particle.data) ?? undefined, at: [p.x, p.y, p.z].map((n) => Number(n.toFixed(4))), size: [p.offsetX, p.offsetY, p.offsetZ].map((n) => Number(n.toFixed(4))), speed: Number(p.velocityOffset.toFixed(4)), amount: p.amount, far: p.longDistance });
  });
  client.on('tab_complete', (p) => note({ suggested: { start: p.start, length: p.length, matches: p.matches.map((m) => (m.tooltip ? [m.match, component(m.tooltip)] : m.match)) } }));
  client.on('experience', (p) => { state.xp = [Number(p.experienceBar.toFixed(3)), p.level, p.totalExperience]; });
  client.on('update_health', (p) => { state.health = [Number(p.health.toFixed(3)), p.food]; });
  let own = bot.entity?.id;
  client.on('login', (p) => { own = p.entityId; });
  client.on('entity_effect', (p) => { if (p.entityId === own) state.effects[p.effectId] = [p.amplifier, p.duration > 0 ? 'timed' : p.duration, p.flags]; });
  client.on('remove_entity_effect', (p) => { if (p.entityId === own) delete state.effects[p.effectId]; });
  client.on('position', (p) => {
    const f = typeof p.flags === 'object' ? p.flags : Object.fromEntries(['x', 'y', 'z', 'yaw', 'pitch'].map((k, i) => [k, !!((p.flags ?? 0) & (1 << i))]));
    const old = state.pos ?? { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    state.pos = Object.fromEntries(['x', 'y', 'z', 'yaw', 'pitch'].map((k) => [k, p[k] + (f[k] ? old[k] : 0)]));
    client.write('teleport_confirm', { teleportId: p.teleportId });
    client.write('position_look', { ...state.pos, onGround: true, flags: { onGround: true, hasHorizontalCollision: false } });
  });
  // (LocalPlayer.lookAt: `/tp … facing` tells the client where to look, in vanilla; its feet or its eyes to the point)
  client.on('face_player', (p) => {
    const at = state.pos, eyes = p.feet_eyes === 1 ? 1.62 : 0;
    const d = [p.x - at.x, p.y - at.y - eyes, p.z - at.z];
    at.yaw = Math.atan2(d[2], d[0]) * 180 / Math.PI - 90;
    at.pitch = -Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180 / Math.PI;
    client.write('position_look', { ...at, onGround: true, flags: { onGround: true, hasHorizontalCollision: false } });
  });
  return { heard, state };
};

const angle = (a) => Number((((a + 180) % 360 + 360) % 360 - 180).toFixed(2)) + 0;
/** types the lines, one after the other: what each brings */
async function type({ bots, ears, blockAt, commandBlock, component, second, slowly }) {
  const trace = [];
  const END = 'endofthisline';
  // (a line's answers have all come when an unknown word typed after it has its own: a refusal, whatever the game rules)
  const settled = async (ear) => {
    await until('the answers', () => ear.heard.some((e) => JSON.stringify(e).includes(END)), 20000);
    const at = ear.heard.findIndex((e) => JSON.stringify(e).includes(END));
    return at - 1;
  };
  const run = async (line) => {
    const { text, kind, who = 0 } = line;
    if (kind === 'do') {
      const [what, ...rest] = text.split(' ');
      const bot = bots[0];
      if (what === 'wait') { await sleep(Number(rest[0])); return []; }
      if (what === 'slot') { bot._client.write('held_item_slot', { slotId: Number(rest[0]) }); await sleep(100); return []; }
      if (what === 'block') return [await blockAt(rest.map(Number))];
      // (a container used, its window as the player has it: vanilla closes one at its next tick)
      if (what === 'open') { bot._client.write('block_place', { hand: 0, location: new Vec3(...rest.map(Number)), direction: 1, cursorX: 0.5, cursorY: 1, cursorZ: 0.5, insideBlock: false, worldBorderHit: false, sequence: 1 }); await until('a window', () => bot.currentWindow); return []; }
      if (what === 'window') {
        await sleep(200);
        const w = bot.currentWindow;
        return [w ? { window: w.type, holds: w.slots.slice(0, w.inventoryStart).flatMap((item, i) => (item ? [[i, item.name, item.count]] : [])) } : { window: null }];
      }
      if (what === 'command') return [masked(await commandBlock(rest.map(Number)), new Map())];
      if (what === 'inv') {
        await sleep(150);
        const all = bot.inventory.slots.map((item, i) => [i, item]).filter(([, item]) => item);
        const stacks = all.map(([i, item]) => [i, masked({ item: item.name, count: item.count, data: (item.components ?? []).map((c) => [c.type, plainDeep(c.data)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), without: (item.removedComponents ?? []).map((c) => c.type ?? c).sort() }, new Map())]);
        // (a run of the same stacks once: [first slot, last slot, stack])
        return stacks.reduce((runs, [i, stack]) => {
          const run = runs.at(-1);
          if (run && run[1] === i - 1 && JSON.stringify(run[2]) === JSON.stringify(stack)) run[1] = i;
          else runs.push([i, i, stack]);
          return runs;
        }, []);
      }
      if (what === 'state') {
        await sleep(150);
        const s = ears[0].state;
        return [{ at: ['x', 'y', 'z'].map((k) => Number(s.pos[k].toFixed(4))), look: [angle(s.pos.yaw), angle(s.pos.pitch)], xp: s.xp, health: s.health, effects: s.effects }];
      }
      throw new Error(`the list: ${line.line}`);
    }
    if (who) {
      await second();
      // (one who is no operator types slowly: ServerGamePacketListenerImpl.detectRateSpam, 20 a line, one less a tick, 200 kicks)
      if (slowly) await sleep(2100);
    }
    if (kind === 'component') return [await component(text.slice(0, text.indexOf('=')), text.slice(text.indexOf('=') + 1))];
    const bot = bots[who], ear = ears[who];
    for (const e of ears) e.heard.length = 0;
    bot.commandTyped = text;
    if (kind === 'suggest') {
      bot._client.write('tab_complete', { transactionId: 1, text });
      await Promise.race([until('suggestions', () => ear.heard.some((e) => e.suggested), 3000).catch(() => {})]);
      return ear.heard.splice(0);
    }
    // (as the game's client: a command with a message is sent with its — absent — signatures)
    const message = /^(say|me|msg|tell|w|kick|ban|ban-ip) /.test(text);
    if (message) bot._client.write('chat_command_signed', { command: text, timestamp: BigInt(Date.now()), salt: 0n, argumentSignatures: [], messageCount: 0, acknowledged: Buffer.alloc(3), checksum: 1 });
    else bot._client.write('chat_command', { command: text });
    // (a signed message goes through the server's message chain: after the commands sent with it)
    if (message) await sleep(120);
    bot._client.write('chat_command', { command: END });
    const at = await settled(ear);
    const own = ear.heard.splice(0).slice(0, at);
    // (what the other player heard)
    await sleep(who || ears.length > 1 ? 60 : 0);
    const other = ears[1 - who]?.heard.splice(0) ?? [];
    return [...own, ...other.filter((e) => !JSON.stringify(e).includes(END)).map((e) => ({ other: e }))];
  };
  for (const line of lines) {
    if (line.line === '# second') continue;
    const m = await run(line);
    trace.push([line.line, m]);
    if (args.includes('--log')) process.stderr.write(`${line.line}\n${m.map((x) => `    ${JSON.stringify(x)}\n`).join('')}`);
  }
  return trace;
}
/** an NBT value as text, its keys sorted: a component's save, the game's or Space Squid's */
const saved = (tag) => (tag.type === 'compound' ? `{${Object.keys(tag.value).sort().map((k) => `${k}:${saved(tag.value[k])}`).join(',')}}`
  : tag.type === 'list' ? `[${tag.value.value.map((value) => saved({ type: tag.value.type, value })).join(',')}]` : snbt.stringify(tag));
/** an item component's data as the protocol gives it, its NBT plain, its numbers short */
const plainDeep = (v) => {
  if (v === null || typeof v !== 'object') return typeof v === 'number' && !Number.isInteger(v) ? Number(Math.fround(v).toPrecision(6)) : v;
  if (typeof v.type === 'string' && 'value' in v && typeof v.value === 'object') return plainNbt(v);
  // (the enchantments of a stack: a map, in no order)
  if (Array.isArray(v)) return v[0]?.level !== undefined && v[0].id !== undefined ? [...v].sort((a, b) => a.id - b.id) : v.map(plainDeep);
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, plainDeep(x)]));
};

/** declare_commands as a tree of plain nodes, only the commands named: { literal | argument: [parser, properties, suggestions], run, to, then } */
const treeOf = ({ nodes, rootIndex }, names) => {
  const flag = (n, k, bit, width = 1) => (typeof n.flags === 'number' ? (n.flags >> bit) & ((1 << width) - 1) : Number(n.flags[k] ?? 0));
  const node = (i) => {
    const n = nodes[i];
    const type = flag(n, 'command_node_type', 0, 2);
    const props = n.extraNodeData?.properties;
    return {
      ...(type === 1 ? { literal: n.extraNodeData.name } : { argument: [n.extraNodeData.name, n.extraNodeData.parser, props && typeof props === 'object' ? Object.fromEntries(Object.entries(props).filter(([k, v]) => k !== 'flags' && v !== undefined && k !== '_value').sort()) : props ?? null, flag(n, 'has_custom_suggestions', 4) ? n.extraNodeData.suggestionType : null] }),
      ...(flag(n, 'has_command', 2) ? { run: 1 } : {}),
      ...(flag(n, 'has_redirect_node', 3) ? { to: nodes[n.redirectNode].extraNodeData?.name ?? 'root' } : {}),
      ...(n.children.length ? { then: n.children.map(node) } : {}),
    };
  };
  return nodes[rootIndex].children.map(node).filter((n) => !names || names.includes(n.literal));
};

// ------------------------------------------------------------------------------------------ the two servers
const SETUP = ['gamerule doMobSpawning false', 'gamerule naturalRegeneration false', 'gamerule doMobLoot false', 'gamerule announceAdvancements false', 'gamerule doDaylightCycle false', 'gamerule doWeatherCycle false', 'gamerule randomTickSpeed 0', 'time set 6000', 'weather clear',
  'gamemode survival Testeur', 'fill -8 99 -8 8 99 8 stone', 'fill -8 100 -8 8 104 8 air', 'tp Testeur 0.5 100 0.5 0 0'];

const client = (options, username) => h.mineflayer.createBot({ username, version: VERSION, keepAlive: true, physicsEnabled: false, plugins: { physics: false }, ...options });
const quiet = (bot) => { bot.lookAt = bot.look = async () => {}; return bot; };

async function vanilla() {
  const port = Number(arg('--port') ?? 26201);
  const server = await vanillaServer({ dir: path.join(scratch, 'vanilla'), port, properties: { gamemode: 'survival', 'level-seed': SEED, 'white-list': false } });
  try {
    const players = new Map();
    const join = async (name) => {
      const bot = quiet(client({ host: '127.0.0.1', port, auth: 'offline' }, name));
      const ear = listen(bot, players);
      bot._client.on('declare_commands', (p) => { bot.commandTree = p; });
      await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
      players.set(bot._client.uuid, name);
      return [bot, ear];
    };
    const [bot, ear] = await join('Testeur');
    await server.rcon.run('op Testeur');
    for (const c of SETUP) await server.rcon.run(c);
    await sleep(1000);
    const bots = [bot], ears = [ear];
    let chest;
    const names = (JSON.parse(fs.readFileSync(path.join(here, 'squid-commands-traces.json'), 'utf8')).tree ?? []).map((n) => n.literal);
    const treeNow = () => treeOf(bot.commandTree, arg('--names')?.split(',') ?? names);
    const commandTree = treeNow();
    const trace = await type({
      bots, ears, slowly: true,
      second: async () => { if (bots.length < 2) { const [b, e] = await join('Autre'); bots.push(b); ears.push(e); await server.rcon.run('tp Autre 1.5 100 1.5'); await sleep(1500); } },
      blockAt: async (p) => { await sleep(150); const b = bot.blockAt(new Vec3(...p)); return { block: b.name, ...b.getProperties() }; },
      commandBlock: async (p) => {
        const out = await server.rcon.run(`data get block ${p.join(' ')}`);
        const last = /LastOutput: '(.*?)', (?:auto|powered|x)/.exec(out)?.[1] ?? /LastOutput: '((?:[^'\\]|\\.)*)'/.exec(out)?.[1];
        return { count: Number(/SuccessCount: (\d+)/.exec(out)[1]), last: last === undefined ? null : JSON.parse(last.replace(/\\(.)/g, '$1')) };
      },
      // (a stone given that component: refused, its codec's words; else put in a chest, what is saved of it)
      component: async (name, value) => {
        const item = `stone[${name}=${value}]`;
        if (!chest) await server.rcon.run(chest = 'setblock 0 102 0 chest');
        const answer = await server.rcon.run(`give Nobody ${item}`);
        const words = answer.match(new RegExp(`^Malformed 'minecraft:${name}' component: '([^]*)'\\.\\.\\.`))?.[1];
        const after = `give Nobody stone[${name}=`.slice(-10) + `${value}]<--[HERE]`;
        if (words !== undefined && answer.endsWith(after)) return { refused: words };
        if (!/^No player was found/.test(answer)) return { refused: null };
        await server.rcon.run(`item replace block 0 102 0 container.0 with ${item}`);
        const kept = /has the following block data: ([^]*)$/.exec(await server.rcon.run(`data get block 0 102 0 Items[0].components."minecraft:${name}"`))?.[1];
        return { saved: kept === undefined ? null : saved(snbt.parse(kept)) };
      },
    });
    const file = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
    fs.writeFileSync(TRACES, pack({ ...file, ...enchantmentsOfTheGame(), version: VERSION, recorded: 'by squid-commands-check.mjs --vanilla: a vanilla 1.21.4 server', tree: commandTree, trace }));
    process.stderr.write(`recorded: ${trace.length} lines\n`);
    for (const b of bots) b.end();
  } finally { await server.stopServer(); }
}
/** the enchantments of the game's own data files: { name: [its levels, its supported_items, the ones it excludes] }, and the items of each supported_items */
function enchantmentsOfTheGame() {
  const { server, javaMajor } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.redstoneTables;
  const dir = path.join(serverData(VERSION, { server, javaMajor }, path.join(scratch, 'data')), 'data/minecraft');
  const read = (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
  const short = (id) => id.replace('minecraft:', '');
  const all = (set, kind) => [set ?? []].flat().flatMap((id) => (id[0] === '#' ? all(read(`tags/${kind}/${short(id.slice(1))}.json`).values, kind) : [short(id)]));
  const enchantments = {}, supported = {};
  for (const name of fs.readdirSync(path.join(dir, 'enchantment')).map((f) => f.slice(0, -5)).sort()) {
    const { max_level: max, supported_items: items, exclusive_set: not } = read(`enchantment/${name}.json`);
    enchantments[name] = [max, String(items), all(not, 'enchantment').join(' ')];
    supported[String(items)] = [...new Set(all(items, 'item'))].sort().join(' ');
  }
  return { enchantments, supported };
}
const pack = ({ trace, tree: commands, ...rest }) => `{\n${Object.entries(rest).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',\n')},\n"tree":[\n${(commands ?? []).map((n) => JSON.stringify(n)).join(',\n')}\n],\n"trace":[\n${trace.map((t) => JSON.stringify(t)).join(',\n')}\n]}\n`;

// ------------------------------------------------------------------------------------------ Space Squid
async function squid(options = {}, before = () => {}) {
  const folder = path.join(scratch, `world${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(folder, { recursive: true });
  const { serv, bot, player, stop, join } = await h.start(folder, { 'view-distance': 3, 'max-players': 4, generation: { name: 'superflat', options: { seed: SEED } }, ...options }, before);
  const errors = [];
  serv.on('error', (e) => errors.push(e));
  return { serv, bot, player, stop, join, errors };
}

/** a component with nothing but a text is that text */
const same = (v) => {
  if (Array.isArray(v)) return v.map(same);
  if (v === null || typeof v !== 'object') return v;
  const keys = Object.keys(v);
  if (keys.length === 1 && keys[0] === 'text') return v.text;
  return Object.fromEntries(keys.sort().map((k) => [k, same(v[k])]));
};
/** where two answers differ (undefined: nowhere). The dedicated server writes some names in English (getString): the
 * game's single player in the player's language, as a component the client translates: `words`, that language's */
const difference = (here, there, words, at = '') => {
  if (typeof there === 'string' && here && typeof here === 'object' && here.translate && Object.keys(here).length === 1 && words[here.translate] === there) return undefined;
  if (here === null || there === null || typeof here !== 'object' || typeof there !== 'object') return here === there ? undefined : `${at}: ${JSON.stringify(here)}, in vanilla ${JSON.stringify(there)}`;
  if (Array.isArray(here) !== Array.isArray(there)) return `${at}: ${JSON.stringify(here)}, in vanilla ${JSON.stringify(there)}`;
  for (const k of new Set([...Object.keys(there), ...Object.keys(here)])) {
    if (!(k in here) || !(k in there)) return `${at}.${k}: ${JSON.stringify(here[k])}, in vanilla ${JSON.stringify(there[k])}`;
    const d = difference(here[k], there[k], words, `${at}.${k}`);
    if (d) return d;
  }
  return undefined;
};

/** the trace, and the tree sent, against vanilla's */
async function traceAndTree() {
  const recorded = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
  // (the traces are a dedicated server's: its commands, /op, /ban, /stop…, which the game's single player has not — singlePlayer)
  const { serv, bot, player, stop, join, errors } = await squid({ dedicated: true });
  const names = recorded.tree.map((n) => n.literal);
  const words = serv.mcData.language;
  const players = new Map([[bot._client.uuid ?? player.uuid, 'Testeur'], [player.uuid, 'Testeur']]);
  const chatTypes = serv._server.options.registryCodec['minecraft:chat_type'].entries.map((e) => e.key.replace('minecraft:', ''));
  const bots = [bot], ears = [listen(bot, players, chatTypes)];
  for (const c of SETUP) await serv.handleCommand(c);
  await until('the platform', () => bot.blockAt(new Vec3(0, 99, 0))?.name === 'stone');
  await sleep(300);
  const failures = [];
  const mine = treeOf(serv.commandsPacket(4), undefined);
  if (JSON.stringify(mine.map((n) => n.literal)) !== JSON.stringify(names)) failures.push(`the tree's commands: ${mine.map((n) => n.literal)}\n    vanilla: ${names}`);
  for (const node of recorded.tree) {
    const d = difference(JSON.parse(JSON.stringify(mine.find((n) => n.literal === node.literal) ?? null)), node, words, node.literal);
    if (d) failures.push(`the tree: ${d}`);
  }
  const trace = await type({
    bots, ears,
    second: async () => { if (bots.length < 2) { const guest = await join('Autre'); players.set(guest.player.uuid, 'Autre'); ears.push(listen(guest.bot, players, chatTypes)); bots.push(guest.bot); guest.player.op = false; await serv.handleCommand('tp Autre 1.5 100 1.5'); await sleep(300); } },
    blockAt: async (p) => { await sleep(50); const b = bot.blockAt(new Vec3(...p)); return { block: b.name, ...b.getProperties() }; },
    commandBlock: async (p) => {
      const be = serv.overworld.getLoadedColumn(Math.floor(p[0] / 16), Math.floor(p[2] / 16)).blockEntities[p.join()];
      return { count: be.SuccessCount?.value ?? 0, last: be.LastOutput ? JSON.parse(be.LastOutput.value) : null };
    },
    component: async (name, value) => {
      const { refused, stack, broken } = given(serv, `stone[${name}=${value}]`);
      if (refused !== undefined) return { refused };
      if (broken) return { broken };
      const kept = stack?.components?.value[`minecraft:${name}`];
      return { saved: kept ? saved(kept) : null };
    },
  });
  // (what the dedicated server has and Space Squid has not: its other commands)
  const ours = (entries) => entries.flatMap((e) => {
    if (typeof e.chat === 'string' && /^\/\S+( |$)/.test(e.chat) && !names.includes(e.chat.slice(1).split(' ')[0])) return [];
    if (e.suggested && e.suggested.matches.includes('advancement')) return [{ suggested: { ...e.suggested, matches: e.suggested.matches.filter((m) => names.includes(m)) } }];
    return [e];
  });
  let count = 0;
  for (const [i, [line, there]] of recorded.trace.entries()) {
    const here = trace[i]?.[1];
    // (taken as a syntax error by the game: nothing more is known of it)
    if (there[0]?.refused === null) { if (('saved' in here[0]) !== ('saved' in there[0])) failures.push(`${line}\n    ${JSON.stringify(here)}, in vanilla ${JSON.stringify(there)}`); continue; }
    const d = difference(same(VARIES(line, JSON.parse(JSON.stringify(here)))), same(VARIES(line, ours(there))), words);
    count++;
    if (d) failures.push(`${line}\n    ${d}`);
  }
  if (errors.length) failures.push(`the server's errors: ${errors.map((e) => e?.stack ?? e).join('\n')}`);
  await stop();
  const shown = args.includes('--print') ? failures : failures.slice(0, 40);
  assert.equal(failures.length, 0, `${failures.length} of ${count} lines are not the game's:\n${shown.join('\n')}`);
  process.stderr.write(`trace: ${count} lines answered as vanilla 1.21.4; the tree of ${names.length} commands is its own\n`);
}
/**
 * An item as /give reads it: refused, in its codec's words, or the stack made. `broken`: what of it cannot be kept or
 * sent — the player's file (one stack that cannot be written lost all of it), read back the same, a guest's packet.
 */
const serializers = {};
function given(serv, item) {
  const version = serv.mcData.version.minecraftVersion;
  let made;
  try { made = serv.commands.game.types.make('item_stack').parse(new (h.lib('commands/brigadier.js').StringReader)(item)).stack(1); } catch (err) {
    if (!err.key) return { broken: err.stack, refused: null };
    return { refused: err.key === 'arguments.item.component.malformed' ? err.text.with[1] : null, key: err.key };
  }
  const { itemDataToNbt, itemFromNbt } = h.lib('itemNbt.js');
  const Item = serv.PrismarineItem, slot = Item.toNotch(made);
  const stack = itemDataToNbt(made, serv.mcData);
  let broken;
  try {
    const kept = Object.keys(stack.components?.value ?? {}).length, wanted = made.components.length + made.removedComponents.length;
    const read = Item.toNotch(itemFromNbt(Item, serv.mcData.itemsByName[made.name], nbt.parseUncompressed(nbt.writeUncompressed({ type: 'compound', name: '', value: stack })).value, serv.mcData));
    // (a value that is its item's own is no part of the patch)
    if (kept !== wanted && !(made.components.length === 1 && made.components[0].type === 'damage')) broken = `saved without ${wanted - kept} of its components`;
    else if (JSON.stringify(plainDeep(read.components)) !== JSON.stringify(plainDeep(slot.components)) && kept === wanted) broken = `read back ${JSON.stringify(plainDeep(read.components))}, was ${JSON.stringify(plainDeep(slot.components))}`;
    const wire = (serializers[version] ??= h.req('minecraft-protocol').createSerializer({ state: 'play', isServer: true, version }));
    wire.createPacketBuffer({ name: 'set_slot', params: { windowId: 0, stateId: 1, slot: 36, item: slot } });
  } catch (err) { broken = err.message; }
  return { stack, broken };
}
/** what is another at each run (the game's age), or in no order (the bans: a hash map's) */
const VARIES = (line, entries) => (line === 'time query gametime' ? entries.map((e) => JSON.parse(JSON.stringify(e).replace(/\d+/g, '0')))
  : line.startsWith('banlist') ? [entries[0], ...entries.slice(1).sort((a, b) => (JSON.stringify(a.chat?.with) < JSON.stringify(b.chat?.with) ? -1 : 1))].filter(Boolean) : entries);

/** what a trace does not show */
async function extras() {
  if (!arg('--version')) await enchantments();
  if (!arg('--version')) { await noCheats(); await singlePlayer(); await ownCommands(); await commandBlockScreen(); await giveOverflow(); await savedXp(); await savedStacks(); await savedMobs(); }
  for (const v of ['1.8.8', '1.12.2', '1.13.2', '1.16.5', '1.18.2', '1.19.2', '1.19.4', '1.20.1', '1.20.4', '1.20.6', '1.21.1', '1.21.3', '1.21.6']) if (!arg('--version') || arg('--version') === v) await olderVersion(v);
}
/** what the player was told since: the components, plain */
const hearing = (bot) => {
  const said = [];
  // (but that he joined, told once he is in the world: it came before the first answer or not)
  const hear = (line) => { if (line.translate !== 'multiplayer.player.joined') said.push(line); };
  bot._client.on('system_chat', (p) => hear(plain(typeof p.content === 'string' ? JSON.parse(p.content) : p.content)));
  bot._client.on('chat', (p) => hear(JSON.parse(p.message)));
  return said;
};

/** /enchant, every enchantment on every item and beside every other one, every level: what the game's data files say */
async function enchantments() {
  const { enchantments: game, supported } = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
  const { serv, player, stop } = await squid({ logging: false });
  const Item = serv.PrismarineItem, names = Object.keys(game), slot = 36 + player.heldItemSlot;
  assert.deepEqual(serv.enchantmentRules.ids().map((id) => id.slice(10)).sort(), names, 'the enchantments');
  const held = (name, enchants = []) => {
    const item = new Item(serv.mcData.itemsByName[name].id, 1);
    player.inventory.slots[slot] = item;
    return Promise.all(enchants.map((e) => use(e)));
  };
  const use = (line) => serv.commands.use(`enchant Testeur ${line}`).then((answer) => ({ ok: 'success' in answer }));
  const wrong = [];
  let pairs = 0;
  for (const name of names) {
    const [max, items, not] = game[name], on = new Set(supported[items].split(' ')), excluded = new Set(not.split(' '));
    for (const item of serv.mcData.itemsArray) {
      if (item.name === 'air') continue;
      await held(item.name);
      const { ok } = await use(name);
      pairs++;
      if (ok !== on.has(item.name)) wrong.push(`${name} on ${item.name}: ${ok ? 'accepted' : 'refused'}`);
    }
    // (its levels: those of the game, no more; the one it is given kept on the stack)
    const item = [...on][0];
    for (let level = 1; level <= max + 1; level++) {
      await held(item);
      const { ok } = await use(`${name} ${level}`);
      const has = player.inventory.slots[slot].componentMap.get('enchantments')?.data.enchantments ?? [];
      if (ok !== (level <= max) || (ok && has[0]?.level !== level)) wrong.push(`${name} ${level} on ${item}: ${ok}, ${JSON.stringify(has)}`);
    }
    // (beside another: refused with itself, with those either of the two excludes)
    for (const other of names) {
      const both = [...on].find((i) => supported[game[other][1]].split(' ').includes(i));
      if (!both) continue;
      await held(both, [other]);
      const { ok } = await use(name);
      const alone = other !== name && !excluded.has(other) && !game[other][2].split(' ').includes(name);
      if (ok !== alone) wrong.push(`${name} beside ${other} on ${both}: ${ok ? 'accepted' : 'refused'}`);
    }
  }
  await stop();
  assert.deepEqual(wrong.slice(0, 20), [], `${wrong.length} answers of /enchant are not the game's`);
  process.stderr.write(`enchant: ${names.length} enchantments on ${pairs / names.length} items, their levels, beside each other: as the game's data\n`);
}

/** a world without cheats: the commands of everybody only, in the tree, the suggestions, /help; the others unknown, as the game has them */
async function noCheats() {
  const { serv, bot, player, stop } = await squid({ 'everybody-op': false });
  const said = hearing(bot);
  const trees = [];
  bot._client.on('declare_commands', (p) => trees.push(treeOf(p).map((n) => n.literal)));
  const type = async (line) => { said.length = 0; bot._client.write('chat_command', { command: line }); await until(line, () => said.length); await sleep(20); return said.slice(); };
  assert.equal(player.op, false);
  assert.deepEqual(treeOf(serv.commandsPacket(0)).map((n) => n.literal), ['me', 'help', 'msg', 'tell', 'w', 'seed']);
  assert.equal((await type('give @s stone'))[0].extra[0].translate, 'command.unknown.command');
  assert.equal((await type('time set day'))[0].extra[0].translate, 'command.unknown.command');
  assert.equal((await type('night'))[0].extra[0].translate, 'command.unknown.command');
  assert.equal((await type('tell @a x'))[0].extra[0].translate, 'argument.entity.selector.not_allowed');
  assert.deepEqual((await type('seed'))[0].translate, 'commands.seed.success');
  const heard = [];
  bot._client.on('tab_complete', (p) => heard.push(p.matches.map((m) => m.match)));
  bot._client.write('tab_complete', { transactionId: 1, text: '/g' });
  bot._client.write('tab_complete', { transactionId: 2, text: '/m' });
  await until('two answers', () => heard.length === 2);
  assert.deepEqual(heard, [[], ['me', 'msg']]);
  // (Space Squid's own: only those that say something are anybody's — /home and /sethome moved who had no right to)
  const own = Object.keys(serv.commands.hash).filter((n) => !serv.commands.own(n).params.op);
  assert.equal(own.sort().join(' '), 'about bug info modpe ping version', 'what anybody may run of Space Squid\'s own');
  for (const line of ['sethome', 'home', 'warp set a']) assert.equal((await type(line))[0].extra[0].translate, 'command.unknown.command', `/${line}`);
  // (made operator: told so by the tree sent again)
  player.op = true;
  await until('the tree of an operator', () => trees.at(-1)?.includes('give'));
  await stop();
  process.stderr.write('without cheats: the commands of everybody, the others unknown; the tree again when an operator\n');
}

/** single player: a dedicated server's own commands (Commands' constructor, its CommandSelection) are unknown there, in the
 * tree, /help and the suggestions too — /stop and /ban sent the world's owner out of it */
async function singlePlayer() {
  const { serv, bot, player, stop } = await squid();
  const said = hearing(bot);
  const type = async (line) => { said.length = 0; bot._client.write('chat_command', { command: line }); await until(line, () => said.length); await sleep(20); return said.slice(); };
  const DEDICATED = ['ban', 'ban-ip', 'banlist', 'deop', 'op', 'pardon', 'pardon-ip', 'stop'];
  assert.deepEqual(treeOf(serv.commandsPacket(4)).map((n) => n.literal).filter((n) => DEDICATED.includes(n)), [], 'not in the tree');
  assert.ok(!(await type('help')).some((l) => DEDICATED.includes(/^\/([\w-]+)/.exec(l.text ?? l)?.[1])), 'nor in /help');
  for (const line of ['stop', 'ban Testeur', 'ban-ip 127.0.0.1', 'banlist', 'op Testeur', 'deop Testeur', 'pardon Testeur', 'pardon-ip 127.0.0.1']) assert.equal((await type(line))[0].extra[0].translate, 'command.unknown.command', `/${line}`);
  assert.ok(serv.players.includes(player) && player.op, 'the owner is still there');
  assert.equal((await type('kick Testeur'))[0].extra[0].translate, 'commands.kick.singleplayer.failed');
  await stop();
  process.stderr.write('single player: none of a dedicated server\'s own commands\n');
}

/** the commands the game does not have: they work, in English or in French, and are neither in the tree nor in /help */
async function ownCommands() {
  const { serv, bot, player, stop } = await squid();
  const said = hearing(bot);
  const OWN = ['ping', 'modpe', 'version', 'bug', 'selector', 'night', 'day', 'velocity', 'portal', 'pile', 'attach', 'warp', 'home', 'sethome', 'changeworld', 'setdata', 'mv', 'enderfight', 'playsoundforall', 'testwindow', 'setblockaction', 'recipe', 'summonMany'];
  const tree = treeOf(serv.commandsPacket(4)).map((n) => n.literal);
  assert.deepEqual(OWN.filter((n) => tree.includes(n)), [], 'not in the tree');
  for (const n of OWN) assert.ok(serv.commands.own(n), `/${n} is still there`);
  const type = async (line) => { said.length = 0; bot._client.write('chat_command', { command: line }); await until(line, () => said.length, 3000); return JSON.stringify(said); };
  player.locale = 'en_us';
  assert.match(await type('version'), /This server is running/);
  assert.match(await type('bug'), /Report/);
  player.locale = 'fr_fr';
  assert.match(await type('version'), /Ce serveur est/);
  assert.match(await type('ping 4'), /Pong \[5\]/);
  assert.match(await type('night'), /commands\.time\.set.*13000/);
  assert.match(await type('sethome'), /[éèà]|maison|domicile/i);
  await type('help');
  await sleep(50);
  assert.ok(!OWN.some((n) => said.some((l) => l.text?.startsWith(`/${n}`))), 'nor in /help');
  await stop();
  process.stderr.write('Space Squid\'s own commands: there, in English and French, out of the tree and of /help\n');
}
/** a command block's screen: its data sent to the operator who uses it, what the screen sends back run, its result shown */
async function commandBlockScreen() {
  const { serv, bot, player, stop } = await squid({ gameMode: 1, logging: false });
  const said = hearing(bot);
  const at = { x: 2, y: 100, z: 2 }, data = [];
  bot._client.on('tile_entity_data', (p) => data.push([`${p.location.x},${p.location.y},${p.location.z}`, plainNbt(p.nbtData)]));
  await serv.handleCommand('tp Testeur 2.5 100 0.5 0 40');
  await serv.handleCommand('setblock 2 100 2 command_block');
  await sleep(200);
  data.length = 0;
  bot._client.write('block_place', { hand: 0, location: at, direction: 2, cursorX: 0.5, cursorY: 0.5, cursorZ: 0, insideBlock: false, worldBorderHit: false, sequence: 1 });
  await until('the block entity', () => data.length);
  const { Command, TrackOutput, SuccessCount, auto, powered } = data[0][1];
  assert.deepEqual([data[0][0], Command, TrackOutput, SuccessCount, auto, powered], ['2,100,2', '', '1b', 0, '0b', '0b'], 'the data of a new one');
  said.length = 0;
  bot._client.write('update_command_block', { location: at, command: 'time add 1', mode: 1, flags: 1 | 4 });
  await until('the answer', () => said.some((c) => c.translate === 'advMode.setCommand.success'));
  await until('a repeating one, always active, runs', () => said.filter((c) => JSON.stringify(c).includes('commands.time.set')).length > 3);
  assert.equal((await player.world.getBlock(new Vec3(2, 100, 2))).name, 'repeating_command_block');
  // (not an operator's: refused, nothing changed)
  player.op = false;
  said.length = 0;
  bot._client.write('update_command_block', { location: at, command: 'stop', mode: 2, flags: 0 });
  await until('refused', () => said.some((c) => c.translate === 'advMode.notAllowed'));
  assert.equal((await player.world.getBlock(new Vec3(2, 100, 2))).name, 'repeating_command_block');
  await stop();
  process.stderr.write('a command block\'s screen: its data, its command run as set, refused to who is no operator\n');
}

/** /give to one whose inventory is full: thrown at their feet, theirs alone (ItemEntity.setTarget), once there is room */
async function giveOverflow() {
  const { serv, player, stop, join } = await squid({ logging: false });
  const guest = await join('Autre');
  await serv.handleCommand('tp @a 0.5 100 0.5 0 90');
  await serv.handleCommand('setblock 0 99 0 stone');
  await serv.handleCommand('give Testeur dirt 2304');
  await serv.handleCommand('give Testeur diamond_sword 2');
  const swords = (p) => p.inventory.slots.filter((s) => s?.name === 'diamond_sword').length;
  await sleep(1200);
  assert.deepEqual([swords(player), swords(guest.player)], [0, 0], 'nobody has them yet, the other player beside');
  player.inventory.updateSlot(20, null);
  player.inventory.updateSlot(21, null);
  await until('theirs, once there is room', () => swords(player) === 2);
  assert.equal(swords(guest.player), 0);
  await stop();
  process.stderr.write('/give over a full inventory: on the ground, for its player alone\n');
}

/** the experience of /xp, its bar and its total, as the world was left */
async function savedXp() {
  const folder = path.join(scratch, 'xp');
  const start = () => h.start(folder, { generation: { name: 'superflat', options: { seed: SEED } }, logging: false });
  let { serv, bot, player, stop } = await start();
  await serv.handleCommand('xp add Testeur 1000');
  await serv.handleCommand('xp add Testeur 3 levels');
  const before = [player.level, player.displayXp, player.xp];
  assert.deepEqual([before[0], before[2]], [29, 1000], '1000 points: 26 levels, and three more, which no point counts for');
  await serv.saveEverything();
  await stop();
  ({ serv, bot, player, stop } = await start());
  assert.deepEqual([player.level, Number(player.displayXp.toFixed(5)), player.xp], [before[0], Number(before[1].toFixed(5)), before[2]], 'the experience, saved');
  await stop();
  process.stderr.write('experience: saved as it was\n');
}

/** a stack that cannot be written (a guest's game may send one): the player's others, saved all the same */
async function savedStacks() {
  const folder = path.join(scratch, 'stacks');
  const start = () => h.start(folder, { generation: { name: 'superflat', options: { seed: SEED } }, logging: false });
  let { serv, player, stop } = await start();
  await serv.handleCommand('give Testeur white_banner');
  await serv.handleCommand('give Testeur diamond 5');
  const banner = player.inventory.slots.find((s) => s?.name === 'white_banner'), bad = { type: 'banner_patterns', data: { layers: [{ pattern: { data: { assetId: 'a:b', translationKey: undefined } }, colorId: 14 }] } };
  banner.components = [bad];
  banner.componentMap = new Map([[bad.type, bad]]);
  await serv.saveEverything();
  await stop();
  ({ serv, player, stop } = await start());
  assert.deepEqual(player.inventory.slots.filter(Boolean).map((s) => [s.name, s.count, s.components?.length ?? 0]), [['white_banner', 1, 0], ['diamond', 5, 0]], 'the inventory, saved');
  await stop();
  process.stderr.write('a stack that cannot be written: its component alone is lost\n');
}

/** mobs given passengers, a UUID and gear by /summon: all of them back when the world is reopened, each once, as they were */
async function savedMobs() {
  const folder = path.join(scratch, 'mobs');
  const start = () => h.start(folder, { generation: { name: 'superflat', options: { seed: SEED } }, logging: false });
  let { serv, player, stop } = await start();
  const { x, y, z } = player.position.floored();
  const summon = (id, nbt) => serv.handleCommand(`summon ${id} ${x} ${y} ${z} ${nbt}`);
  await summon('pig', '{NoAI:1b,CustomName:\'"Monture"\',Passengers:[{id:"chicken",NoAI:1b,CustomName:\'"Cavalier"\',Passengers:[{id:"rabbit",NoAI:1b}]}]}');
  await summon('cow', '{NoAI:1b,UUID:[I;1,2,3,4],HandItems:[{id:"diamond_sword"},{id:"nosuch"}],ArmorItems:[{},{},{id:"iron_chestplate",components:{damage:5}},{}]}');
  await serv.handleCommand('enchant @e[type=cow] sharpness 3');
  const mobs = () => Object.values(serv.entities).filter((e) => e.type === 'mob').map((e) => [e.name, e.customName?.text ?? e.customName, e.equipment.map((i) => i && [i.name, i.enchants.map((n) => n.lvl).join(), i.componentMap.get('damage')?.data])]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const before = mobs();
  assert.deepEqual(before.map(([name]) => name), ['chicken', 'cow', 'pig', 'rabbit']);
  assert.deepEqual(before[1][2].filter(Boolean), [['diamond_sword', '3', undefined], ['iron_chestplate', '', 5]]);
  // (twice: what is read is written again)
  for (let i = 0; i < 2; i++) {
    await serv.saveEverything();
    await stop();
    ({ serv, player, stop } = await start());
    await until('the mobs, back', () => mobs().length === 4, 3000).catch(() => {});
    assert.deepEqual(JSON.stringify(mobs()), JSON.stringify(before), 'the mobs of the world reopened');
  }
  assert.ok('success' in await serv.commands.use('kill 00000001-0000-0002-0000-000300000004'), 'by its UUID');
  await stop();
  process.stderr.write('mobs summoned with passengers, a UUID and gear: back with the world\n');
}

/** a world of an earlier version: its tree as its own clients read it, the items and blocks of its time, the answers through the network's serializer (a guest's) */
async function olderVersion(version) {
  const { serv, bot, player, stop, errors } = await squid({ version, logging: false });
  const said = hearing(bot);
  const from = (v) => serv.mcData.version['>='](v);
  const protocol = h.req('minecraft-protocol');
  const serializer = protocol.createSerializer({ state: 'play', isServer: true, version }), parser = protocol.createDeserializer({ state: 'play', isServer: false, version });
  const network = [];
  const through = (name, params) => {
    try { return parser.parsePacketBuffer(serializer.createPacketBuffer({ name, params })).data.params; } catch (e) { network.push(`${name}: ${e.message}`); return undefined; }
  };
  player._client.on('writePacket', (name, params) => { if (/chat|declare_commands|tab_complete|title|experience|set_slot/.test(name)) through(name, params); });
  let suggested;
  bot._client.on('tab_complete', (p) => { suggested = p.matches.map((m) => (typeof m === 'string' ? m : m.match)); });
  const type = async (line) => {
    said.length = 0;
    if (from('1.19')) bot._client.write('chat_command', { command: line, timestamp: 0n, salt: 0n, argumentSignatures: [], messageCount: 0, acknowledged: Buffer.alloc(3) });
    else bot._client.write('chat', { message: `/${line}` });
    await until(`${version}: ${line}`, () => said.length, 5000);
    await sleep(10);
    return JSON.stringify(said);
  };
  const complete = async (text) => {
    suggested = undefined;
    bot._client.write('tab_complete', from('1.13') ? { transactionId: 1, text } : { text, assumeCommand: false });
    await until(`${version}: ? ${text}`, () => suggested, 5000);
    return suggested;
  };
  const held = () => player.inventory.slots.find(Boolean);
  if (from('1.13')) {
    const tree = through('declare_commands', serv.commandsPacket(4));
    if (tree) assert.deepEqual(treeOf(tree).map((n) => n.literal), treeOf(serv.commandsPacket(4)).map((n) => n.literal), `${version}: the tree`);
    assert.ok((await complete('/give @s dia')).includes('minecraft:diamond'));
    assert.deepEqual(await complete('/gamemode c'), ['creative']);
  } else {
    // (the completion of before: whole words, from the last space)
    assert.deepEqual((await complete('/give @p dia')).slice(0, 2), ['diamond', 'diamond_axe']);
    assert.deepEqual(await complete('/gamem'), ['/gamemode']);
    assert.deepEqual(await complete('/gamemode c'), ['creative']);
    assert.deepEqual(await complete('Tes'), ['Testeur']);
  }
  const sword = from('1.20.5') ? 'diamond_sword[enchantments={sharpness:5}]' : from('1.13') ? 'diamond_sword{Enchantments:[{id:"minecraft:sharpness",lvl:5s}]}' : 'diamond_sword 1 0 {ench:[{id:16,lvl:5}]}';
  await type('clear @s').catch(() => {});
  assert.match(await type(`give @s ${sword}`), /commands\.give\.success/, `${version}: /give`);
  assert.deepEqual([held().name, held().enchants.map((e) => e.lvl)], ['diamond_sword', [5]], `${version}: the item given`);
  assert.match(await type('enchant @s unbreaking 2'), /commands\.enchant\.success/, `${version}: /enchant`);
  assert.equal(held().enchants.length, 2);
  assert.match(await type('enchant @s smite'), /commands\.enchant\.failed\.incompatible/, `${version}: /enchant with one it excludes`);
  assert.match(await type('enchant @s power'), /commands\.enchant\.failed\.incompatible/, `${version}: /enchant on another's item`);
  assert.match(await type(`setblock ~ ~3 ~ ${from('1.13') ? 'red_wool' : 'wool 14'}`), /commands\.setblock\.success/, `${version}: /setblock`);
  assert.match(await type('fill ~ ~3 ~ ~2 ~3 ~ stone'), /commands\.fill\.success/, `${version}: /fill`);
  assert.match(await type('xp add @s 5 levels'), /commands\.experience\.add\.levels/, `${version}: /xp`);
  assert.equal(player.level, 5);
  assert.match(await type('kill @e[type=pig'), /argument\.entity\.options\.unterminated.*command\.context\.here/, `${version}: a refusal and its context`);
  assert.match(await type('title @s title {"text":"Titre","color":"gold"}'), /commands\.title\.show\.title/, `${version}: /title`);
  assert.match(await type('gamemode creative'), /commands\.gamemode\.success\.self/, `${version}: /gamemode`);
  if (from('1.20.5')) components(serv, version);
  if (!from('1.13')) {
    assert.match(await type('testforblock ~ ~3 ~ stone'), /found the block/);
    // (the data value before the count, the NBT last)
    const wool = () => player.inventory.slots.filter((s) => s?.name === 'wool').map((s) => [s.metadata, s.count]);
    for (const data of [14, 3]) await type(`give @p wool 64 ${data}`);
    assert.match(await type('clear @p wool 14'), /commands\.clear\.success/, `${version}: /clear`);
    assert.deepEqual(wool(), [[3, 64]], `${version}: the red wool alone`);
    await type('clear @p wool 3 10');
    assert.deepEqual(wool(), [[3, 54]]);
    assert.match(await type('clear @p wool -1 -1 {a:1}'), /clear\.failed/);
    assert.match(await type('clear @p wool'), /commands\.clear\.success/);
    const at = player.position.floored();
    assert.match(await type(`setblock ${at.x + 2} ${at.y} ${at.z} chest 2 replace {Items:[{Slot:0b,id:"minecraft:diamond",Count:3b}]}`), /commands\.setblock\.success/, `${version}: /setblock's NBT`);
    assert.equal(serv.overworld.getLoadedColumn(at.x + 2 >> 4, at.z >> 4).blockEntities[`${at.x + 2},${at.y},${at.z}`].Items.value.value[0].Count.value, 3);
    await type(`fill ${at.x} ${at.y + 3} ${at.z} ${at.x + 1} ${at.y + 3} ${at.z} stone 1`);
    assert.match(await type(`fill ${at.x} ${at.y + 3} ${at.z} ${at.x + 2} ${at.y + 3} ${at.z} wool 3 replace stone 1`), /commands\.fill\.success.*2/, `${version}: /fill's data value of what it replaces`);
    assert.match(await type('gamemode 0 @p[r=10,m=1]'), /commands\.gamemode\.success/, `${version}: the options of its selectors`);
  }
  await stop();
  assert.deepEqual([network, errors.map((e) => e?.message ?? String(e))], [[], []], `${version}: what a guest is sent, the server's errors`);
  process.stderr.write(`${version}: its commands, its tree and its answers\n`);
}

/** the components of 1.20.5 and its followers: each value this version takes kept, and sent, as its own */
function components(serv, version) {
  const from = (v) => serv.mcData.version['>='](v);
  const values = lines.filter((l) => l.kind === 'component').map((l) => l.text);
  const known = values.map((v) => [v, given(serv, `stone[${v}]`)]);
  const none = (wrong, what) => { if (wrong.length) throw new Error(`${version}: ${what}\n    ${wrong.slice(0, 20).join('\n    ')}`); };
  none(known.filter(([, r]) => r.broken).map(([v, r]) => `${v}: ${r.broken}`), 'what is given cannot be kept or sent');
  const OWN = [
    ['custom_model_data=5', !from('1.21.4')], ['fire_resistant={}', !from('1.21.2')], ['item_model="a"', from('1.21.2')], ['jukebox_playable={song:"cat"}', from('1.21') && !from('1.21.5')], ['lock="a"', !from('1.21.2')],
    ['food={nutrition:1,saturation:1f,eat_seconds:2,effects:[{effect:{id:"speed",duration:5},probability:0.5}]}', true],
    ['attribute_modifiers=[{type:"generic.attack_damage",uuid:[I;1,2,3,4],name:"a",amount:5,operation:"add_value"}]', !from('1.21')],
    ['custom_name={text:"a",color:"red"}', from('1.21.5')], ['dyed_color=[1.0,0.0,0.0]', from('1.21.5')], ['enchantments={levels:{sharpness:1}}', !from('1.21.5')], ['can_break=[{blocks:"stone"}]', from('1.21.5')],
    ['tooltip_display={hide_tooltip:true,hidden_components:["lore"]}', from('1.21.5')], ['jukebox_playable="cat"', from('1.21.5')], ['weapon={item_damage_per_attack:2}', from('1.21.5')], ['break_sound="entity.item.break"', from('1.21.5')], ['potion_duration_scale=0.5', from('1.21.5')],
  ];
  none(OWN.map(([v, taken]) => [given(serv, `stone[${v}]`), v, taken]).filter(([r, , taken]) => r.broken || (r.refused === undefined) !== taken).map(([r, v]) => `${v}: ${r.broken ?? r.refused ?? r.key ?? 'taken'}`), 'its own forms');
  process.stderr.write(`${version}: ${known.filter(([, r]) => r.stack).length} components' values taken of ${values.length}\n`);
}

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  if (args.includes('--vanilla')) return vanilla();
  const only = arg('--only');
  if (!only || only !== 'extras') await traceAndTree();
  if (!only || only === 'extras') await extras();
}

const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-commands-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-commands-check FAILED: ${err?.stack ?? err}\n(kept in ${scratch})\n`);
  process.exit(1);
});
