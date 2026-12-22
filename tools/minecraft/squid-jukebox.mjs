// squid-check.mjs's jukebox: what a player's client is sent while a jukebox plays — the note particle each second, the
// disc's level events, the allays dancing, the disc on the ground —, the same scenario on Space Squid and on a vanilla 1.21.4 server, stepped a
// tick at a time (squid-check-jukebox.json, recorded with `squid-check.mjs <tree> --vanilla`); then the other versions
// single player offers (from 1.19 the disc plays, from 1.19.4 its notes), in their own packets, each read back.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, settle, sleep, until } from './squid-harness.mjs';
import { startVanillaServer } from './vanilla-server.mjs';

const TRACES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'squid-check-jukebox.json');
const NEAR = 3, FAR = 12; // the allays' x: one within a jukebox's 10 blocks, one out of them

/** the packets of the scenario, as `at()` (the part of the scenario and its tick) finds them */
const record = (bot, at, events) => {
  const allays = new Map();
  bot._client.on('spawn_entity', (p) => { if (p.type === bot.registry.entitiesByName.allay.id) allays.set(p.entityId, p.x < 6 ? 'near' : 'far'); });
  bot._client.on('world_particles', (p) => {
    const name = p.particle?.type ?? bot.registry.particles?.[p.particleId]?.name;
    if (name !== 'note') return;
    const colour = [0, 1, 2, 3].some((i) => Math.abs(p.offsetX - i / 24) < 1e-6);
    events.push([...at(), 'note', [p.x, p.y, p.z, colour, p.offsetY, p.offsetZ, p.velocityOffset ?? p.particleData, p.amount ?? p.particles, !!p.longDistance, !!p.alwaysShow]]);
  });
  bot._client.on('world_event', (p) => {
    if (p.effectId === 1010 || p.effectId === 1011) events.push([...at(), 'event', [p.effectId, p.data, p.location.x, p.location.y, p.location.z]]);
  });
  const dancing = bot.registry.entitiesByName.allay.metadataKeys.indexOf('dancing');
  const { music_disc_cat: disc, jukebox } = bot.registry.itemsByName, items = new Set();
  bot._client.on('entity_metadata', (p) => {
    for (const m of p.metadata) {
      if (![disc.id, jukebox.id].includes(m.value?.itemId) || items.has(p.entityId)) continue;
      items.add(p.entityId);
      events.push([...at(), 'item', [m.value.itemId === disc.id ? 'disc' : 'jukebox']]);
    }
    for (const m of p.metadata) if (m.key === dancing && allays.has(p.entityId)) events.push([...at(), 'dancing', [allays.get(p.entityId), !!m.value]]);
  });
};

/** the jukebox at 0 11 0: a disc played 45 ticks, its player away, taken out, played again to its end, taken out then; and
 * a playing one replaced by the commands: its disc gone and its song stopped, or out of it when destroyed */
async function scenario(d) {
  await d.cmd('fill -3 10 -3 14 10 3 stone');
  for (const x of [NEAR, FAR]) {
    await d.cmd(`fill ${x - 1} 11 -1 ${x + 1} 12 1 glass`);
    await d.cmd(`setblock ${x} 11 0 air`);
    await d.allay(x + 0.5, 11, 0.5);
  }
  await d.cmd('setblock 0 11 0 jukebox');
  await d.tp(0.5, 11, -1.5);
  await d.hold('music_disc_cat');
  await d.step(2, 'before');
  await d.use('insert');
  await d.step(45);
  // (more than 32 blocks away: no note sent)
  await d.tp(-39.5, 11, 0.5);
  await d.step(25, 'away');
  await d.tp(0.5, 11, -1.5);
  await d.use('eject');
  await d.step(25);
  await d.use('again');
  await d.step(2);
  await d.songTicks(3690);
  await d.step(40, 'end');
  await d.use('eject once over');
  await d.step(3);
  for (const command of ['setblock 0 11 0 stone', 'fill 0 11 0 0 11 0 stone', 'setblock 0 11 0 jukebox', 'setblock 0 11 0 stone destroy', 'fill 0 11 0 0 11 0 stone destroy']) {
    await d.cmd('setblock 0 11 0 air');
    await d.cmd('setblock 0 11 0 jukebox');
    await d.hold('music_disc_cat');
    await d.use(`before ${command}`);
    await d.step(2);
    d.enter(command);
    await d.cmd(command);
    await d.step(3);
  }
}

const driver = (bot, events, parts) => {
  let part = 'setup', tick = 0;
  record(bot, () => [part, tick], events);
  // (the physics plugin's part kept: a teleport confirmed and answered with the place — until it is, a server ignores the
  // player's uses and moves; a hair above it, as a falling client: Space Squid holds a teleport's place until the client's
  // move differs from it)
  bot._client.on('position', (p) => {
    bot._client.write('teleport_confirm', { teleportId: p.teleportId });
    bot._client.write('position_look', { x: p.x, y: p.y + 0.001, z: p.z, yaw: p.yaw, pitch: p.pitch, onGround: false, flags: { onGround: false, hasHorizontalCollision: false } });
  });
  return {
    enter(name) { part = name; tick = 0; parts.push(name); },
    async step(n, name, one) {
      if (name) this.enter(name);
      for (let i = 0; i < n; i++) {
        tick++;
        await one();
      }
    },
  };
};

async function squidTrace(h, scratch) {
  const { serv, bot, player, stop } = await h.start(path.join(scratch, 'jukebox'), { gameMode: 1, 'view-distance': 4 });
  serv.stopTickInterval();
  const { Vec3 } = h.req('vec3');
  const events = [], parts = [];
  const base = driver(bot, events, parts);
  const pos = new Vec3(0, 11, 0);
  const d = {
    enter: base.enter,
    cmd: async (c) => {
      // (a failure in the game's words is an answer: the jukebox put where it is)
      try { await serv.commands.use(c, { player }, true); } catch (e) { if (!/Could not set the block/.test(e.message)) throw e; }
      await settle();
    },
    // (Space Squid's /summon throws its mob from the player: placed here)
    allay: async (x, y, z) => { serv.spawnMob(serv.mcData.entitiesByName.allay.id, player.world, new Vec3(x, y, z), { velocity: new Vec3(0, 0, 0) }); await sleep(10); },
    tp: async (x, y, z) => { await player.teleport(new Vec3(x, y, z)); await settle(); },
    hold: async (name) => { player.inventory.updateSlot(36 + player.heldItemSlot, new serv.PrismarineItem(serv.mcData.itemsByName[name].id, 1)); await settle(); },
    step: (n, name) => base.step(n, name, async () => { serv.tickCount++; serv.emit('tick', 0.05, serv.tickCount); await sleep(15); }),
    use: async (name) => { base.enter(name); await bot.activateBlock(bot.blockAt(pos)); await settle(); },
    songTicks: async (n) => { (await serv.blockEntityAt(player.world, pos)).ticks_since_song_started = { type: 'long', value: [0, n] }; },
  };
  try {
    await scenario(d);
  } finally { await stop(); }
  return { events, parts };
}

async function vanillaTrace(h, scratch, port) {
  const server = await startVanillaServer({ dir: path.join(scratch, 'vanilla'), port, properties: ['max-players=2', 'view-distance=4', 'simulation-distance=4'] });
  const run = (c) => server.rcon.run(c);
  const events = [], parts = [];
  const at = new (h.req('vec3').Vec3)(0, 11, 0);
  let bot;
  try {
    bot = h.mineflayer.createBot({ host: '127.0.0.1', port, username: 'Testeur', version: VERSION, auth: 'offline', plugins: { physics: false } });
    bot.lookAt = async () => {};
    const base = driver(bot, events, parts);
    await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
    const gameTime = async () => Number(/(-?\d+)/.exec(await run('time query gametime'))[1]);
    for (const c of ['tick freeze', 'gamerule randomTickSpeed 0', 'gamerule doMobSpawning false', 'forceload add -48 -16 31 15', 'gamemode creative Testeur', 'tp Testeur 0.5 11 -1.5']) await run(c);
    for (const x of [-48, 0, 16]) await until(`the chunk at ${x} loaded`, async () => /passed/.test(await run(`execute if loaded ${x} 10 0`)), 30000);
    const d = {
      enter: base.enter,
      cmd: async (c) => { const r = await run(c); await sleep(100); if (/Unknown|Incorrect|Expected|Invalid/.test(r)) throw new Error(`vanilla: ${c}: ${r}`); },
      allay: (x, y, z) => d.cmd(`summon allay ${x} ${y} ${z} {PersistenceRequired:1b}`),
      tp: async (x, y, z) => { await run(`tp Testeur ${x} ${y} ${z}`); await sleep(200); },
      hold: async (name) => { await run(`item replace entity Testeur weapon.mainhand with ${name}`); await sleep(100); },
      step: (n, name) => base.step(n, name, async () => {
        const before = await gameTime();
        await run('tick step 1');
        await until('a tick stepped', async () => (await gameTime()) > before);
        await sleep(60);
      }),
      use: async (name) => {
        await until('the jukebox seen', () => bot.blockAt(at)?.name === 'jukebox');
        base.enter(name);
        await bot.activateBlock(bot.blockAt(at));
        await sleep(300);
      },
      songTicks: async (n) => { await d.cmd(`data merge block 0 11 0 {ticks_since_song_started:${n}L}`); },
    };
    await scenario(d);
  } finally {
    bot?.end();
    await server.stopServer();
  }
  return { events, parts };
}

export async function recordJukebox(h, scratch, port) {
  const { events } = await vanillaTrace(h, scratch, port);
  const out = { recorded: `squid-check.mjs --vanilla: a vanilla ${VERSION} server, stepped a tick at a time`, events };
  fs.writeFileSync(TRACES, `{\n"recorded": ${JSON.stringify(out.recorded)},\n"events": [\n${events.map((e) => JSON.stringify(e)).join(',\n')}\n]\n}\n`);
  process.stderr.write(`${events.length} events recorded in ${TRACES}\n`);
}

/** the trace against vanilla's: notes and level events at the same ticks, the same items out in each part; the allays'
 * dancing at the same ticks but one (the game sends an entity's data with its tracker's next turn) */
async function sameAsVanilla(h, scratch) {
  const { events } = await squidTrace(h, scratch);
  const vanilla = JSON.parse(fs.readFileSync(TRACES, 'utf8')).events;
  const exact = (list) => list.filter((e) => e[2] === 'note' || e[2] === 'event').map((e) => JSON.stringify(e)).sort();
  assert.deepEqual(exact(events), exact(vanilla), 'the notes and level events, tick by tick as vanilla\'s');
  const items = (list) => list.filter((e) => e[2] === 'item').map((e) => [e[0], ...e[3]].join(': ')).sort();
  assert.deepEqual(items(events), items(vanilla), 'the discs out of it as vanilla\'s');
  const dancing = (list) => list.filter((e) => e[2] === 'dancing');
  const [ours, theirs] = [dancing(events), dancing(vanilla)];
  assert.deepEqual(ours.map((e) => [e[0], ...e[3]]), theirs.map((e) => [e[0], ...e[3]]), 'the allays dance as vanilla\'s');
  ours.forEach((e, i) => assert.ok(Math.abs(e[1] - theirs[i][1]) <= 1, `dancing at tick ${e[1]}, vanilla ${theirs[i][1]}`));
}

/**
 * The other versions: from 1.19 the disc plays and the allay dances, from 1.19.4 its notes, first after 20 ticks before
 * 1.21; then what stops the song. The level events are those vanilla 1.19.2, 1.19.3, 1.19.4 and 1.20.4 servers sent a bot
 * for the same (2026-12-22): 1011 from 1.19.4; before — 1011 was an iron door closing to 1.19.2's client, nothing to
 * 1.19.3's —, 1010 without a disc when it is taken, none when the song ends or a command replaces the jukebox.
 */
async function otherVersions(h, scratch) {
  const { Vec3 } = h.req('vec3');
  const { createSerializer, createDeserializer } = h.req('minecraft-protocol/src/transforms/serializer');
  const states = h.req('minecraft-protocol/src/states');
  const expected = { '1.18.2': [], '1.19.2': [], '1.19.3': [], '1.19.4': [20, 40], '1.20.6': [20, 40], '1.21.1': [1, 21, 41] };
  for (const [version, ticks] of Object.entries(expected)) {
    const world = path.join(scratch, `jukebox-${version}`);
    let session = await h.start(world, { version, gameMode: 1 });
    let tick = 0, notes = [], levelEvents = [], dancing;
    const listen = () => {
      const { serv, bot } = session;
      const serializer = createSerializer({ state: states.PLAY, isServer: true, version });
      const deserializer = createDeserializer({ state: states.PLAY, isServer: false, version });
      /** the packet as a LAN guest reads it: its bytes in the version's protocol, read back */
      const readBack = (name, params) => deserializer.parsePacketBuffer(serializer.createPacketBuffer({ name, params })).data.params;
      const allay = serv.mcData.entitiesByName.allay?.id;
      const allays = new Set();
      serv.stopTickInterval();
      bot._client.on('world_particles', (p) => { readBack('world_particles', p); notes.push(tick); });
      bot._client.on('world_event', (p) => { if (p.effectId === 1010 || p.effectId === 1011) levelEvents.push(`${p.effectId}/${readBack('world_event', p).data ? 'disc' : 0}`); });
      bot._client.on('spawn_entity', (p) => { if (p.type === allay) allays.add(p.entityId); });
      bot._client.on('entity_metadata', (p) => {
        if (allays.has(p.entityId) && p.metadata.some((m) => m.key === 16)) dancing = readBack('entity_metadata', p).metadata.find((m) => m.key === 16).value;
      });
    };
    const run = async (n) => {
      for (let i = 0; i < n; i++) {
        tick++;
        session.serv.tickCount++;
        session.serv.emit('tick', 0.05, session.serv.tickCount);
        await sleep(15);
        discs();
      }
    };
    // (every disc thrown out so far, those the player has picked up since too)
    let thrown = new Set();
    const discs = () => {
      for (const e of Object.values(session.serv.entities)) if (e.item?.name === 'music_disc_cat') thrown.add(e.id);
      return thrown.size;
    };
    try {
      listen();
      const { serv, bot, player } = session;
      const pos = player.position.floored().offset(2, 0, 0);
      const hasRecord = async () => (await player.world.getBlock(pos)).getProperties().has_record;
      const insert = async () => {
        player.inventory.updateSlot(36 + player.heldItemSlot, new serv.PrismarineItem(serv.mcData.itemsByName.music_disc_cat.id, 1));
        await settle();
        await bot.activateBlock(bot.blockAt(pos));
        await settle();
      };
      await serv.setBlock(player.world, pos, serv.mcData.blocksByName.jukebox.defaultState);
      if (version !== '1.18.2') serv.spawnMob(serv.mcData.entitiesByName.allay.id, player.world, pos.offset(2.5, 0, 0.5), { velocity: new Vec3(0, 0, 0) });
      await insert();
      assert.equal(await hasRecord(), version !== '1.18.2', `${version}: the disc in`);
      await run(45);
      assert.deepEqual(notes, ticks, `${version}: the notes' ticks`);
      assert.equal(dancing, version === '1.18.2' ? undefined : true, `${version}: the allay dances`);
      if (version === '1.18.2') continue;
      const [taken, stopped] = serv.mcData.version['>=']('1.19.4') ? [['1011/0'], ['1011/0']] : [['1010/0'], []];
      const after = async (what, n, does) => {
        const before = discs();
        levelEvents = [];
        await does();
        await run(n);
        await settle();
        return { what: `${version}: ${what}`, levelEvents, dancing, discs: discs() - before };
      };
      const sent = (what, list, out) => ({ what: `${version}: ${what}`, levelEvents: list, dancing: false, discs: out });
      assert.deepEqual(await after('taken out', 2, () => bot.activateBlock(bot.blockAt(pos))), sent('taken out', taken, 1));
      await insert();
      await run(21);
      assert.equal(dancing, true);
      assert.deepEqual(await after('its end', 3, async () => {
        const be = await serv.blockEntityAt(player.world, pos);
        be[be.TickCount ? 'TickCount' : 'ticks_since_song_started'] = { type: 'long', value: [0, 100000] };
      }), sent('its end', stopped, 0));
      await bot.activateBlock(bot.blockAt(pos));
      await settle();
      for (const [command, list, out] of [['stone', stopped, 0], ['stone destroy', taken, 1]]) {
        await serv.setBlock(player.world, pos, serv.mcData.blocksByName.jukebox.defaultState);
        await insert();
        await run(21);
        assert.equal(dancing, true);
        assert.deepEqual(await after(command, 21, () => serv.commands.use(`setblock ${pos.x} ${pos.y} ${pos.z} ${command}`, { player }, true)), sent(command, list, out));
      }
      if (version === '1.19.4') {
        await serv.setBlock(player.world, pos, serv.mcData.blocksByName.jukebox.defaultState);
        await insert();
        // (saved and opened again: it goes on playing; broken, before 1.20.5: its disc out, the allay still)
        await session.stop();
        session = await h.start(world, { version, gameMode: 1 });
        listen();
        await settle();
        tick = 0, notes = [], thrown = new Set();
        await run(45);
        // (a tick or two of the server's own may run before it is stopped: the second apart, not the first one's tick)
        assert.deepEqual([notes.length, notes[1] - notes[0]], [2, 20], `${version}: it plays on after the world is opened again`);
        const before = discs();
        await session.serv.setBlock(session.player.world, pos, 0);
        const heard = notes.length;
        await run(45);
        assert.equal(discs(), before + 1, `${version}: broken, its disc out`);
        assert.equal(await session.serv.blockEntityAt(session.player.world, pos), undefined);
        assert.equal(notes.length, heard, `${version}: no note once broken`);
      }
    } finally { await session.stop(); }
  }
  // (an open-to-LAN world's other players: each within 32 blocks sent the note)
  const { serv, player, stop } = await h.start(path.join(scratch, 'jukebox-lan'), {});
  try {
    const sent = [];
    const guest = (dx, name) => ({ world: player.world, position: player.position.offset(dx, 0, 0), _client: { write: (packet) => sent.push([name, packet]) } });
    const pos = player.position.floored();
    const be = { id: { type: 'string', value: 'minecraft:jukebox' }, RecordItem: { type: 'compound', value: serv.blockEntityStack.tag(new serv.PrismarineItem(serv.mcData.itemsByName.music_disc_cat.id, 1)) }, ticks_since_song_started: { type: 'long', value: [0, 0] } };
    const players = serv.players.slice();
    serv.players.push(guest(30, 'near'), guest(40, 'far'));
    try { serv.tickJukebox(player.world, pos, be); } finally { serv.players.length = players.length; }
    assert.deepEqual(sent.filter(([, packet]) => packet === 'world_particles').map(([name]) => name), ['near'], 'a guest within 32 blocks gets the note');
  } finally { await stop(); }
}

export async function jukeboxCheck(h, scratch) {
  await sameAsVanilla(h, scratch);
  await otherVersions(h, scratch);
}
