#!/usr/bin/env node
// The browser's single player commands (Space Squid: @zardoy/flying-squid, Orthros' patch of it: dist/lib/commands/)
// against the game's own: the lines of squid-commands-list.txt — each command's successes, refusals and syntax errors,
// selectors, coordinates, block and item arguments, suggestions, command blocks — typed one after the other by a
// player, and everything the player is told by each (the chat's components: keys, arguments, colours, hover and click
// events; titles, sounds, particles, suggestions), what they hold and where they are, equal to what a vanilla 1.21.4
// server answered the same player (squid-commands-traces.json, recorded with --vanilla). The command tree sent
// (declare_commands) is that server's, reduced to the commands Space Squid has. Then what a trace does not show (extras):
// /enchant over every enchantment and every item against the game's data files (lib/commands/tables.json, itself checked
// by tools/minecraft/command-tables.mjs), the versions before 1.21.4, the commands the game does not have, a world
// without cheats.
//   node tools/minecraft/squid-commands-check.mjs <client tree> [--squid <copy>] [--only trace|tree|extras] [--print]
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

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && ['--squid', '--port', '--only'].includes(args[i - 1]))) ?? '.');
const TRACES = path.join(here, 'squid-commands-traces.json');
const LIST = path.join(here, 'squid-commands-list.txt');
const scratch = `/tmp/orthros-scratch/squid-commands-check/${process.pid}`;
const h = loadSquid(tree, { squid: arg('--squid') });
const { Vec3 } = h.req('vec3');
const nbt = h.req('prismarine-nbt');
const VERSION = '1.21.4';
const SEED = 20261222;

/** the lines of the list: { line, kind: 'command' | 'suggest' | 'do', who } */
const lines = fs.readFileSync(LIST, 'utf8').split('\n').filter((l) => l && !l.startsWith('#')).map((line) => {
  if (line.startsWith('? ')) return { line, kind: 'suggest', text: line.slice(2) };
  if (line.startsWith('!')) return { line, kind: 'do', text: line.slice(1) };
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
async function type({ bots, ears, blockAt, commandBlock, second, slowly }) {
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
    });
    const file = JSON.parse(fs.readFileSync(TRACES, 'utf8'));
    fs.writeFileSync(TRACES, pack({ ...file, version: VERSION, recorded: 'by squid-commands-check.mjs --vanilla: a vanilla 1.21.4 server', tree: commandTree, trace }));
    process.stderr.write(`recorded: ${trace.length} lines\n`);
    for (const b of bots) b.end();
  } finally { await server.stopServer(); }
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
  const { serv, bot, player, stop, join, errors } = await squid();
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
    if (SINGLE_PLAYER[line]) { assert.ok(SINGLE_PLAYER[line](JSON.stringify(here)), `${line}: ${JSON.stringify(here)}`); continue; }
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
/** what is another at each run (the game's age), or in no order (the bans: a hash map's) */
const VARIES = (line, entries) => (line === 'time query gametime' ? entries.map((e) => JSON.parse(JSON.stringify(e).replace(/\d+/g, '0')))
  : line.startsWith('banlist') ? [entries[0], ...entries.slice(1).sort((a, b) => (JSON.stringify(a.chat?.with) < JSON.stringify(b.chat?.with) ? -1 : 1))].filter(Boolean) : entries);
/** the lines the game's single player answers otherwise than its dedicated server: the seed is anybody's (SeedCommand) */
const SINGLE_PLAYER = {
  '@2 seed': (here) => here.includes('commands.seed.success'),
  '@2 help': (here) => ['/me <action>', '/seed', '/w -> msg'].every((l) => here.includes(l)) && !here.includes('/give'),
};

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  if (args.includes('--vanilla')) return vanilla();
  const only = arg('--only');
  if (!only || only !== 'extras') await traceAndTree();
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
