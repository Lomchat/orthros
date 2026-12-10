#!/usr/bin/env node
// The web client's single player (Space Squid: @zardoy/flying-squid, Orthros' patch of it) and a mineflayer bot, both
// from a built client tree (dev.sh's or build.sh's), joined in memory as the client joins them (its customServer.ts and
// customClient.js): no browser, ~10 s. What a player does in an inventory, checked against the server's own state and
// the client's view of it (no ghost item): survival 2x2 crafting (logs, planks, a crafting table — shift-click crafts
// while the ingredients last, a drag shares a stack), closing gives the cursor and the grid back, shift-click, number
// keys, F, a double click, Q and Ctrl+Q, a click outside the window, a chest without duplication, a crafting table (a
// pattern at the top of its grid), a 64 stack and a worn pickaxe picked up whole, more than 100 entities, the pause (no
// tick, deadlines moved on), and the inventory after the world is saved and loaded again. It fails on a tree without
// Orthros' patch of Space Squid.
//   node tools/minecraft/squid-check.mjs <client tree>    (e.g. /tmp/orthros-scratch/mcdev/<name>/tree)
import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const tree = path.resolve(process.argv[2] ?? '.');
const scratch = `/tmp/orthros-scratch/squid-check/${process.pid}`;
const req = createRequire(path.join(tree, 'package.json'));
// (the bot's physics is off: mineflayer's physics plugin needs @nxg-org/mineflayer-physics-util, which the client
// bundles from its TypeScript sources — a stub answers its require)
const stub = new Proxy(function () {}, { get: (t, k) => (k === '__esModule' ? false : stub), apply: () => stub, construct: () => stub });
const load = Module._load;
Module._load = function (request, ...rest) { return request === '@nxg-org/mineflayer-physics-util' ? stub : load.call(this, request, ...rest); };
// (as in a page: no console prompt nor exit hook of the server's own)
globalThis.__hot_reload = true;
globalThis.window = globalThis;
const states = req('minecraft-protocol/src/states');
const mineflayer = req('mineflayer');
const { createMCServer } = req('flying-squid/dist');
const VERSION = '1.21.4';

// ---------------------------------------------------------------- the in-memory channel (the client's customClient.js)
class Channel extends EventEmitter {
  constructor(isServer, version) { super(); this.version = version; this.isServer = !!isServer; this.state = states.HANDSHAKING; }
  get state() { return this.protocolState; }
  set state(s) {
    const old = this.protocolState;
    this.protocolState = s;
    window.serverDataChannel[this.isServer ? 'emitServer' : 'emitClient'] = (parsed) => {
      this.emit(parsed.name, parsed.params, parsed);
      this.emit('packet_name', parsed.name, parsed.params, parsed);
    };
    this.emit('state', s, old);
  }
  end(reason) { this._endReason = reason; this.emit('end', reason); }
  write(name, params) {
    this.emit('writePacket', name, params);
    setTimeout(() => window.serverDataChannel[this.isServer ? 'emitClient' : 'emitServer']?.({ name, params, state: this.state }));
  }
  writeBundle() {}
  writeRaw() {}
}
class LocalServer extends EventEmitter {
  constructor(version) { super(); this.version = version; this.clients = {}; }
  listen() { this.emit('connection', new Channel(true, this.version)); }
  close() {}
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, test, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await sleep(20); }
  throw new Error(`timed out: ${what}`);
};

/** The local server on `worldFolder` (superflat, survival), and the bot joined. */
async function start(worldFolder) {
  window.serverDataChannel = {};
  const serv = createMCServer({
    'online-mode': false, version: VERSION, worldFolder, gameMode: 0, difficulty: 0, 'max-players': 1, 'max-entities': 100,
    'everybody-op': true, generation: { name: 'superflat', options: {} }, 'view-distance': 1, kickTimeout: 10000,
    plugins: {}, pluginsFolder: false, modpe: false, keepAlive: false, logging: false, savingInterval: false,
    startingPearls: false, Server: LocalServer,
  });
  serv.looseProtocolMode = true;
  if (!serv.pluginsReady) await new Promise((resolve) => serv.once('pluginsReady', resolve));
  const bot = mineflayer.createBot({ username: 'Testeur', version: VERSION, connect() {}, Client: Channel, keepAlive: false, maxCatchupTicks: 0, plugins: { physics: false } });
  // (the physics plugin's, which activateBlock calls: nothing to turn here)
  bot.lookAt = bot.look = async () => {};
  const supportFeature = bot.supportFeature;
  bot.supportFeature = (f) => (f === 'transactionPacketExists' ? false : supportFeature(f));
  bot.emit('inject_allowed');
  bot._client.emit('connect');
  await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
  await until('the player on the server', () => serv.players[0]);
  const stop = async () => { bot.end(); await Promise.race([serv.quit().catch(() => {}), sleep(1000)]); };
  return { serv, bot, player: serv.players[0], stop };
}

async function main() {
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(scratch, { recursive: true });
  const world = path.join(scratch, 'world');
  let { serv, bot, player, stop } = await start(world);
  const Item = serv.PrismarineItem;
  const id = (name) => serv.mcData.itemsByName[name].id;
  const inv = () => player.inventory;
  const total = (name, w = inv()) => w.slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
  const clientTotal = (name) => bot.inventory.slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
  const settle = () => sleep(150);
  /** the client's inventory as the server's: '' or the first difference */
  const difference = () => {
    for (let i = 0; i < 46; i++) {
      const a = inv().slots[i], b = bot.inventory.slots[i];
      if ((a?.type ?? null) !== (b?.type ?? null) || (a?.count ?? 0) !== (b?.count ?? 0)) return `slot ${i}: server ${a?.name}x${a?.count}, client ${b?.name}x${b?.count}`;
    }
    return (inv().selectedItem?.count ?? 0) !== (bot.inventory.selectedItem?.count ?? 0) ? 'the cursor' : '';
  };
  const checkView = async (what) => { await settle(); assert.equal(difference(), '', `${what}: the client's inventory differs from the server's`); };
  // (a click as the client's inventory library sends a drag, a double click or a click outside: no prediction)
  const raw = (slot, mouseButton, mode, windowId = 0) => bot._client.write('window_click', { windowId, stateId: 0, slot, mouseButton, mode, changedSlots: [], cursorItem: { itemCount: 0 } });

  // ---- a survival world: not hardcore, no starting pearls; logs -> planks -> crafting tables in the 2x2 grid
  assert.equal(bot.game.hardcore, false, 'a survival world is not hardcore');
  assert.equal(total('ender_pearl'), 0, 'no starting pearls');
  inv().updateSlot(36, new Item(id('oak_log'), 2));
  await settle();
  await bot.clickWindow(36, 0, 0);
  await bot.clickWindow(1, 0, 0);
  await until('planks in the result slot', () => inv().slots[0]?.name === 'oak_planks' && bot.inventory.slots[0]?.name === 'oak_planks');
  await bot.clickWindow(0, 0, 1);
  await settle();
  assert.equal(total('oak_planks'), 8, 'a shift-click on the result crafts while the logs last');
  assert.equal(total('oak_log'), 0);
  await checkView('after a shift-click on the result');
  await bot.clickWindow(inv().slots.findIndex((s, i) => i > 4 && s?.name === 'oak_planks'), 0, 0);
  for (const [slot, button] of [[-999, 0], [1, 1], [2, 1], [3, 1], [4, 1], [-999, 2]]) raw(slot, button, 5);
  await until('a crafting table in the result slot', () => inv().slots[0]?.name === 'crafting_table');
  assert.deepEqual([1, 2, 3, 4].map((i) => inv().slots[i]?.count), [2, 2, 2, 2], 'a left drag shares the stack');
  await checkView('after a drag');
  await bot.clickWindow(0, 0, 0);
  await settle();
  assert.deepEqual([1, 2, 3, 4].map((i) => inv().slots[i]?.count), [1, 1, 1, 1], 'taking the result uses one of each');
  await bot.clickWindow(0, 0, 0);
  await settle();
  assert.equal(inv().selectedItem?.count, 2, 'a second result onto the same cursor');
  await bot.clickWindow(37, 0, 0);
  await checkView('after crafting');
  assert.equal(total('crafting_table'), 2);

  // ---- closing the inventory: the cursor and the grid back in it
  inv().updateSlot(2, new Item(id('stick'), 3));
  await settle();
  await bot.clickWindow(37, 1, 0);
  await settle();
  bot._client.write('close_window', { windowId: 0 });
  bot.inventory.selectedItem = null;
  await settle();
  assert.equal(inv().selectedItem, null);
  assert.equal(total('crafting_table'), 2, 'the cursor goes back into the inventory');
  assert.equal(total('stick'), 3, 'the grid goes back into the inventory');
  await checkView('after closing');

  // ---- shift-click, number key, F, double click, outside the window, Q, Ctrl+Q
  inv().updateSlot(9, new Item(id('cobblestone'), 40));
  inv().updateSlot(10, new Item(id('cobblestone'), 30));
  await settle();
  await bot.clickWindow(9, 0, 1);
  await settle();
  assert.ok(inv().slots.slice(36, 45).some((s) => s?.name === 'cobblestone' && s.count === 40), 'shift-click: to the hotbar');
  await bot.clickWindow(10, 3, 2);
  await settle();
  assert.equal(inv().slots[39]?.name, 'cobblestone', 'number key 4');
  await bot.clickWindow(39, 40, 2);
  await settle();
  assert.equal(inv().slots[45]?.count, 30, 'F: to the off-hand');
  await checkView('after shift-click and number keys');
  await bot.clickWindow(45, 0, 0);
  raw(45, 0, 6);
  await settle();
  assert.equal(inv().selectedItem?.count, 64, 'a double click gathers the stacks');
  await checkView('after a double click');
  raw(-999, 1, 0);
  await settle();
  raw(-999, 0, 0);
  await settle();
  assert.equal(inv().selectedItem, null);
  await checkView('after a click outside the window');
  const items = (name) => Object.values(serv.entities).filter((e) => e.name === 'item' && e.item?.name === name);
  assert.deepEqual(items('cobblestone').map((e) => e.item.count).sort((a, b) => a - b), [1, 63], 'thrown: one, then the rest');
  inv().updateSlot(20, new Item(id('dirt'), 10));
  await settle();
  await bot.clickWindow(20, 0, 4);
  await bot.clickWindow(20, 1, 4);
  await settle();
  assert.equal(inv().slots[20], null);
  assert.deepEqual(items('dirt').map((e) => e.item.count).sort((a, b) => a - b), [1, 9], 'Q: one, Ctrl+Q: the stack');
  for (const e of [...items('cobblestone'), ...items('dirt')]) e.destroy();
  await checkView('after Q and Ctrl+Q');

  // ---- a chest: a stack moved in by shift-click is not left in the inventory as well
  const chestPos = player.position.floored().offset(2, 0, 0);
  await serv.setBlockType(player.world, chestPos, serv.mcData.blocksByName.chest.id);
  inv().updateSlot(11, new Item(id('dirt'), 10));
  await settle();
  const opened = new Promise((resolve) => bot.once('windowOpen', resolve));
  await serv.openContainer(player, player.world, chestPos);
  const chest = await opened;
  await settle();
  await bot.clickWindow(chest.inventoryStart + 2, 0, 1);
  await settle();
  assert.equal(player.customWindow?.slots[0]?.name, 'dirt', 'the stack is in the chest');
  bot.closeWindow(chest);
  await settle();
  assert.equal(total('dirt'), 0, 'and no longer in the inventory');
  await checkView('after the chest');

  // ---- a crafting table: planks into its grid, sticks crafted while they last, the rest given back on closing
  const tablePos = player.position.floored().offset(-2, 0, 0);
  await serv.setBlockType(player.world, tablePos, serv.mcData.blocksByName.crafting_table.id);
  inv().updateSlot(12, new Item(id('oak_planks'), 5));
  await settle();
  const tableOpened = new Promise((resolve) => bot.once('windowOpen', resolve));
  await bot.activateBlock(bot.blockAt(tablePos));
  const table = await tableOpened;
  await settle();
  const planks = table.inventoryStart + 3;
  await bot.clickWindow(planks, 0, 0);
  await bot.clickWindow(1, 1, 0);
  await bot.clickWindow(4, 1, 0);
  await bot.clickWindow(4, 1, 0);
  await until('sticks in the table\'s result (the pattern at the top of the grid)', () => player.customWindow?.slots[0]?.name === 'stick');
  const sticks = total('stick');
  await bot.clickWindow(0, 0, 1);
  await settle();
  assert.equal(total('stick') - sticks, 4, 'a shift-click on the result: sticks while the grid allows (one craft)');
  assert.equal(player.customWindow.slots[0]?.name, 'oak_button', 'one plank left in the grid: a button, and no more sticks');
  bot.closeWindow(table);
  await settle();
  assert.equal(total('oak_planks'), 3, 'the planks left on the cursor and in the grid come back');
  await checkView('after the crafting table');

  // ---- picked up whole: a 64 stack, a worn pickaxe (its components)
  const itemEntity = serv.mcData.entitiesByName.item.id;
  serv.spawnObject(itemEntity, player.world, player.position.clone(), { item: new Item(id('stone'), 64), pickupTime: 1, deathTime: 60000 });
  const pick = Item.fromNotch(Item.toNotch(new Item(id('diamond_pickaxe'), 1)));
  pick.components.push({ type: 'damage', data: 100 });
  pick.componentMap.set('damage', pick.components.at(-1));
  serv.spawnObject(itemEntity, player.world, player.position.clone(), { item: pick, pickupTime: 1, deathTime: 60000 });
  await until('both picked up', () => total('stone') === 64 && total('diamond_pickaxe') === 1);
  assert.equal(inv().slots.find((s) => s?.name === 'diamond_pickaxe').componentMap.get('damage')?.data, 100, 'the pickaxe keeps its damage');
  await until('the client sees them', () => clientTotal('stone') === 64);
  await checkView('after the pickups');
  // ---- more than 100 entities: none refused
  for (let i = 0; i < 120; i++) serv.spawnObject(itemEntity, player.world, player.position.offset(30, 5, 30), { item: new Item(id('stick'), 1), pickupTime: 1e9, deathTime: 60000 });
  assert.ok(Object.keys(serv.entities).length > 120, 'more than 100 entities');

  // ---- the pause: no tick, the deadlines moved on
  const item = items('stick')[0];
  const born = item.bornTime, ticks = serv.tickCount;
  serv.pause();
  await sleep(400);
  assert.equal(serv.tickCount, ticks, 'no tick while paused');
  serv.resume();
  assert.ok(item.bornTime - born >= 380, 'the despawn time moved on by the pause');
  await sleep(200);
  assert.ok(serv.tickCount > ticks, 'ticks again after it');

  // ---- saved, loaded again: the same inventory
  const contents = () => player.inventory.slots.map((s) => (s ? `${s.name}x${s.count}` : '')).join(',');
  const before = contents();
  await serv.writeLevelDat();
  await serv.savePlayersSingleplayer();
  await stop();
  await sleep(300);
  ({ serv, bot, player, stop } = await start(world));
  await settle();
  assert.equal(contents(), before, 'the inventory is the same after the world is loaded again');
  await stop();
}

// (the process ends with the check: an unsettled wait would otherwise end it silently with status 0)
const keepAlive = setInterval(() => {}, 1000);
main().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write('squid-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-check FAILED: ${err?.stack ?? err}\n(world kept in ${scratch})\n`);
  process.exit(1);
});
