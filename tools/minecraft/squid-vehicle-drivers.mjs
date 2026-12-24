// What the checks of the browser's single player vehicles against the game (squid-minecart-check.mjs, squid-boat-check.mjs)
// share: a scenario's driver on Space Squid and on the scratch vanilla 1.21.4 server (vanilla-harness.mjs's stages) — the
// same commands, clicks, keys and packets on both, what they track read after every tick —, the recorder of the packets a
// player gets of the vehicles, the traces' file and what two traces have apart.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { sleep, until } from './squid-harness.mjs';
import { FLOOR_Y, playerActions, squidStage, vanillaStage } from './vanilla-harness.mjs';

/** the entity types of vehicles, by their names or ids */
export const VEHICLE = /(minecart|_boat|_raft)$/;

/** the packets a player gets of the carts, as text (`name {…}`), the entity ids and the UUIDs left out, the two forms of a
 * motion (the packet's, the in-memory client's) one */
export const CART_PACKETS = ['spawn_entity', 'rel_entity_move', 'entity_move_look', 'entity_look', 'sync_entity_position', 'entity_teleport', 'entity_velocity', 'set_passengers', 'entity_metadata', 'entity_destroy', 'entity_status'];
export const packetRecorder = (bot, isCart) => {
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
      // (the flags as read from their bits too)
      if (rest.flags) rest.flags = { ...rest.flags, _value: undefined };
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
  // (a command's answer does not say what it is)
  return nbt.Motion && !nbt.Health
    ? [...ENTITY_KEYS.flatMap(numbers), Number(nbt.OnGround?.value ?? 0), nbt.Passengers?.value?.value?.length ?? 0] : [...numbers('Pos'), Number(nbt.Health?.value ?? 0)];
};

/** what a cart (or a block: its slots) holds, from its NBT, as text; undefined for a plain cart */
const HELD = ['LootTable', 'Enabled', 'Fuel', 'PushX', 'PushZ', 'fuse', 'SuccessCount', 'Delay'];
export const held = (nbt) => {
  if (!nbt) return null;
  const fields = HELD.filter((k) => nbt[k]).map((k) => `${k} ${typeof nbt[k].value === 'number' ? Number(nbt[k].value.toFixed(6)) + 0 : nbt[k].value}`);
  if (nbt.Items) fields.push(`[${(nbt.Items.value.value ?? []).map(({ Slot, id, count }) => `${Slot.value} ${id.value.replace('minecraft:', '')} ${count.value}`).join(', ')}]`);
  return fields.length ? fields.join(', ') : undefined;
};
/** the entity a player has with an entity's UUID */
const entityWith = (bot, { UUID }) => {
  const uuid = UUID.value.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  return Object.values(bot.entities).find((e) => String(e.uuid).replaceAll('-', '') === uuid);
};
/** where a mob looks, as text: its yaw as the server has it, its head's from there as a player was told it, in the packet's
 * steps — an animal turned to one side of a full boat or the other by its id: as if its id were even */
const lookOf = (tag, entity, nbt) => {
  const yaw = Number(nbt.Rotation.value.value[0]);
  const told = Math.round((180 - entity.headYaw * 180 / Math.PI) * 256 / 360), head = ((told - Math.floor(yaw * 256 / 360) + 128) % 256 + 256) % 256 - 128;
  return `${tag}: yaw ${Number(yaw.toFixed(3)) + 0}, head ${Math.abs(head) === 64 && entity.id % 2 ? -head : head}`;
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
/** where the server sends a driven vehicle back, as text */
const backTo = ({ x, y, z, yaw }) => ` sent back to ${[x, y, z, yaw].map((v) => Number(v.toFixed(5)) + 0).join(' ')}`;
/** a scenario's entity gone at its first tick is not the scenario's: a monster in a Peaceful world is taken away, and what it
 * was there to show compares nothing with nothing */
const stillThere = (name) => {
  let checked = 0;
  return (tracked, { e }) => {
    for (; checked < tracked.length; checked++) assert.ok(e[checked], `${name}: ${tracked[checked].tag ?? 'the player'} is gone after its first tick`);
  };
};

/** the two servers' drivers of a scenario, by its name: { d, trace(), stop() } (`h`: squid-harness.mjs's loadSquid; `scratch`:
 * where the worlds are made) */
export function vehicleDrivers(h, { scratch }) {
  const { Vec3 } = h.req('vec3');
  const snbt = h.req('flying-squid/dist/lib/snbt');
  async function squidDriver(name) {
    const stage = await squidStage(h, path.join(scratch, name));
    const { serv, bot, player, errors, cmd, actions, tick, state, stop } = stage;
    assert.ok(serv.vehicles, 'Space Squid has vehicles (serv.vehicles)');
    // (a player as any on the vanilla server, not the one whose world it is)
    serv.worldOwner = '';
    let watched = [];
    const tracked = [], trace = [], there = stillThere(name);
    let packets;
    const tagged = (tag) => Object.values(serv.entities).find((e) => (e.savedNbt?.Tags?.value?.value ?? []).includes(tag));
    const nbtOf = (e) => (e.type === 'player'
      ? { Pos: { value: { value: [e.position.x, e.position.y, e.position.z] } } } : serv.entityToNbt(e));
    /** (every cart there was) */
    const carts = new Set();
    serv.on('newEntity', (e) => { if (VEHICLE.test(serv.mcData.entities[e.entityType]?.name)) carts.add(e.id); });
    let slots = [], counted = [], sentBack = '';
    bot._client.on('vehicle_move', (p) => { sentBack = backTo(p); });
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
      /** where some mobs look, once the players around have been told (every third tick) */
      looks: (label, ...tags) => d.sample(label, tags.map((tag) => { const e = tagged(tag); return lookOf(tag, bot.entities[e.id], nbtOf(e)); }).join('; ')),
      async cart(tag, x, y, z, nbt = '{}', kind = 'minecart') { await d.cmd(`summon ${kind} ${x.toFixed(4)} ${y} ${z.toFixed(4)} {Tags:["${tag}"]${nbt.length > 2 ? `,${nbt.slice(1)}` : '}'}`); await d.track(tag, kind); },
      async mob(tag, type, x, y, z, more = '') { await d.cmd(`summon ${type} ${x} ${y.toFixed(1)} ${z} {NoAI:1b,Tags:["${tag}"]${more}}`); await d.track(tag); },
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
      /** the inventory key aboard */
      async openInventory() { bot._client.write('entity_action', { entityId: player.id, actionId: 'open_inventory', jumpBoost: 0 }); await sleep(50); },
      /** the held item used from a place, the way the player looks */
      async useItem(item, from, yaw, pitch) {
        player.inventory.updateSlot(36, new serv.PrismarineItem(serv.mcData.itemsByName[item].id, 1));
        player.heldItemSlot = 0;
        await player.teleport(new Vec3(...from));
        await sleep(20);
        await actions.useItem(yaw, pitch);
      },
      /** what its rider's client says of the vehicle it drives, and what the server answers */
      async drive(x, y, z, yaw, onGround = false) {
        sentBack = '';
        bot._client.write('vehicle_move', { x, y, z, yaw, pitch: 0, onGround });
        await sleep(15);
        await d.sample(`drive${sentBack}`);
      },
      async paddles(leftPaddle, rightPaddle) { bot._client.write('steer_boat', { leftPaddle, rightPaddle }); await sleep(15); },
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
    bot._client.on('spawn_entity', (p) => { const { name } = registry.entities[p.type]; if (VEHICLE.test(name)) { carts.add(p.entityId); kinds.set(name, p.entityId); } });
    let slots = [], counted = [], sentBack = '';
    bot._client.on('vehicle_move', (p) => { sentBack = backTo(p); });
    const tracked = [], trace = [], there = stillThere(name);
    const nbtOf = async (selector) => {
      const out = await run(`data get entity ${selector}`);
      const at = out.indexOf('{');
      return at < 0 ? undefined : snbt.parse(out.slice(at)).value;
    };
    /** where an entity is (the NBT of one that rides has its vehicle's x and z: Entity.saveWithoutId): a marker sent there */
    await run('kill @e[tag=probe]');
    await run(`summon marker 0 ${FLOOR_Y} 0 {Tags:["probe"]}`);
    const placeOf = async (selector) => {
      await run(`execute at ${selector} run tp @e[tag=probe,limit=1] ~ ~ ~`);
      return (await nbtOf('@e[tag=probe,limit=1]')).Pos.value.value.map(Number);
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
        if (t.player) { e.push(await placeOf('Testeur')); k.push(undefined); continue; }
        const nbt = await nbtOf(t.selector);
        const read = entitySample(nbt);
        if (nbt?.Health) read.splice(0, 3, ...await placeOf(t.selector));
        e.push(read);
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
      async mob(tag, type, x, y, z, more = '') { await d.cmd(`summon ${type} ${x} ${y.toFixed(1)} ${z} {NoAI:1b,Tags:["${tag}"]${more}}`); await d.track(tag); },
      async looks(label, ...tags) {
        await sleep(50);
        const all = [];
        for (const tag of tags) { const nbt = await nbtOf(`@e[tag=${tag},limit=1]`); all.push(lookOf(tag, entityWith(bot, nbt), nbt)); }
        await d.sample(label, all.join('; '));
      },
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
        const { selector, kind } = tracked.find((t) => t.tag === tag);
        let target = { id: [...carts].at(-1) };
        if (!stay) {
          const { Pos } = await nbtOf(selector);
          const [x, y, z] = Pos.value.value;
          await run(`tp Testeur ${x} ${y} ${z + 1.5}`);
          target = await cartSeen(x, y, z, kind);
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
      async openInventory() { bot._client.write('entity_action', { entityId: bot.entity.id, actionId: 'open_inventory', jumpBoost: 0 }); await run('time query gametime'); await sleep(50); },
      async useItem(item, from, yaw, pitch) {
        await run(`item replace entity Testeur hotbar.0 with ${item}`);
        await run(`tp Testeur ${from.join(' ')}`);
        await sleep(150);
        await actions.useItem(yaw, pitch);
      },
      async drive(x, y, z, yaw, onGround = false) {
        sentBack = '';
        const before = await gameTime();
        bot._client.write('vehicle_move', { x, y, z, yaw, pitch: 0, onGround });
        await run('time query gametime');
        await sleep(15);
        assert.equal(await gameTime(), before, 'the move within the tick');
        await d.sample(`drive${sentBack}`);
      },
      async paddles(leftPaddle, rightPaddle) { bot._client.write('steer_boat', { leftPaddle, rightPaddle }); await run('time query gametime'); },
      async stand(p) { await run(`tp Testeur ${p.join(' ')}`); await sleep(200); actions.look(0, 0); await sleep(1500); },
      async packets() { packets = packetRecorder(bot, (p) => [p.entityId, ...(p.entityIds ?? [])].some((id) => carts.has(id))); },
      /** the game running, five ticks a second (a cart a player rides is never frozen) */
      async live(rate = 5) { live = true; await run(`tick rate ${rate}`); await run('tick unfreeze'); await sleep(500); await nextTick(); await d.sample('live'); },
      async frozen() { live = false; await run('tick freeze'); await run('tick rate 20'); }
    };
    return { d, trace: () => trace, stop };
  }
  return { squidDriver, vanillaDriver };
}

// ------------------------------------------------------------------------------------------------ the traces' file
/** kept small: each sample only what changed since the one before — [label, [[block, state]…], [[entity, its numbers | null]…]] */
export const packTrace = (trace) => {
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
export const unpackTrace = ({ palette, samples }) => {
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
export const traceDifference = (mine, theirs) => {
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

// ------------------------------------------------------------------------------------------------ recorded, compared
/** a check's traces, `file` (`by`: the check that records them) */
export const readTraces = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).scenarios : {});
const writeTraces = (file, by, scenarios) => fs.writeFileSync(file, JSON.stringify({ version: '1.21.4', recorded: `by ${by} --vanilla: a vanilla 1.21.4 server, read after each tick`, scenarios })
  .replace(/\],\["/g, '],\n["').replace(/\],\[(\d+),\[\[/g, '],\n[$1,[[').replace(/"palette":/g, '\n"palette":') + '\n');
/** the scenarios `names` played on a vanilla server and recorded */
export async function recordTraces(h, { vanillaDriver }, { server, scenarios, names, file, by }) {
  const registry = h.req('prismarine-registry')('1.21.4');
  const recorded = readTraces(file);
  for (const name of names) {
    const { d, trace, stop } = await vanillaDriver(server, name, registry);
    try { await scenarios[name](d); } finally { await stop(); }
    recorded[name] = packTrace(trace());
    process.stderr.write(`vanilla ${name}: ${trace().length} samples\n`);
    writeTraces(file, by, recorded);
  }
}
/** the scenarios `names` played on Space Squid: what each has that the vanilla server's trace has not; `chanceless`: those
 * where nothing rare may happen by chance (Math.random held still) */
export async function compareTraces({ squidDriver }, { scenarios, names, file, print, chanceless = [] }) {
  const recorded = readTraces(file), failures = [];
  for (const name of names) {
    const { d, trace, errors, stop } = await squidDriver(name);
    let broken;
    const { random } = Math;
    if (chanceless.includes(name)) Math.random = () => 0.99993;
    try { await scenarios[name](d); } catch (e) { broken = e; } finally { Math.random = random; await stop(); }
    const diff = recorded[name] ? traceDifference(trace(), unpackTrace(recorded[name])) : 'no vanilla trace recorded';
    if (broken) failures.push(`${name}: ${broken.stack}`);
    if (errors.length) failures.push(`${name}: ${errors[0]}`);
    if (diff) failures.push(`${name}: ${diff}`);
    process.stderr.write(`${name}: ${diff ? 'DIFFERS' : 'as vanilla'} (${trace().length} samples)\n`);
    if (print) {
      const theirs = recorded[name] ? unpackTrace(recorded[name]) : [];
      trace().forEach((a, i) => process.stderr.write(`  ${a.t}\t${a.s.join(' | ')}\n${a.e.map((e, j) => `    ${j} ${JSON.stringify(e)}\n      ${JSON.stringify(theirs[i]?.e[j])}`).join('\n')}\n`));
    }
  }
  return failures;
}
