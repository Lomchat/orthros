#!/usr/bin/env node
// The web client's single player (Space Squid: @zardoy/flying-squid, Orthros' patch of it) and a mineflayer bot, both
// from a built client tree (dev.sh's or build.sh's), joined in memory as the client joins them (its customServer.ts and
// customClient.js): no browser, ~30 s. What a player does in an inventory, checked against the server's own state and
// the client's view of it (no ghost item): survival 2x2 crafting (logs, planks, a crafting table — shift-click crafts
// while the ingredients last, a drag shares a stack), closing gives the cursor and the grid back, shift-click, number
// keys, F, a double click, Q and Ctrl+Q, a click outside the window, a chest without duplication, a crafting table (a
// pattern at the top of its grid), a 64 stack and a worn pickaxe picked up whole, more than 100 entities, the pause (no
// tick, deadlines moved on), the game's autosave (after its ticks, none while paused), the inventory after the world is
// saved and loaded again (and a chest: the stacks' wear, name, enchantments and potion; the level beside the points; the
// creatures and the stacks on the ground; the chunks nothing changed marked so), the Nether left as soon as entered, a block mined and its item kept together by a page closed without leaving (the players
// written after the chunks), and each server's quit ending at once. Then survival in a Normal world:
// sprinting drains the food bar and a full one heals, eating bread, a potion of regeneration
// and a poisonous one, a death (the death message, the inventory on the ground, nothing kept, the level event after the
// respawn as after the login, a LAN guest's request by name) and keep_inventory, the
// rain (/weather), the day count and the typed game rules after the world is loaded again, an explosion (obsidian
// stands, a chest spills), blocks broken by hand (a hopper spills its items, a door's two halves give one door, a
// redstone torch put on a block's side comes back), air under water; a world made as Create World makes it (its mode,
// commands and difficulty
// in level.dat, read back over the client's defaults; its bonus chest; a world saved before GameType was written keeps
// none); each dig and use acknowledged after its block changes (a creative dig, a door, a bucket) and a bucket's sound
// not sent back to its user; a section of more than 32 blocks, then more than 256, saved as the game reads
// it and read back block for block; a world with a section an earlier client saved without its blocks opened, its land
// made again — at the next opening when the generator fails at this one; signs, books, a lectern and block entities, and a
// stack of each data component, through a save, then blown up (signsBooksBlockEntities); a world of 1.16.5 and one of 1.20.4
// (olderVersions); a playing jukebox's notes, its allay and its events as a vanilla server's (squid-jukebox.mjs). It
// fails on a tree without Orthros' patch of Space Squid.
//   node tools/minecraft/squid-check.mjs <client tree> [--squid <copy>]   (e.g. /tmp/orthros-scratch/mcdev/<name>/tree;
//     --squid: an editable copy of Space Squid — dev.sh dep-patch — run in place of the installed one)
//   node tools/minecraft/squid-check.mjs <client tree> --vanilla [--port 26301]   records the jukebox's trace
//     (squid-check-jukebox.json) on a scratch vanilla server (vanilla-server.mjs), and checks nothing
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION, loadSquid, settle, sleep, until, within } from './squid-harness.mjs';
import { jukeboxCheck, recordJukebox } from './squid-jukebox.mjs';

const args = process.argv.slice(2);
const squid = args.includes('--squid') ? args[args.indexOf('--squid') + 1] : undefined;
const tree = path.resolve(args.find((a, i) => !a.startsWith('--') && !['--squid', '--port'].includes(args[i - 1])) ?? '.');
const scratch = `/tmp/orthros-scratch/squid-check/${process.pid}`;
const harness = loadSquid(tree, { squid });
const { req, start } = harness;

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
  const items = (name) => Object.values(serv.entities).filter((e) => e.name === 'item' && e.item?.name === name);
  raw(-999, 1, 0);
  await settle();
  assert.deepEqual(items('cobblestone').map((e) => e.item.count), [1], 'a right click outside throws one');
  assert.equal(inv().selectedItem?.count, 63, 'and keeps the rest on the cursor');
  raw(-999, 0, 0);
  await settle();
  assert.equal(inv().selectedItem, null);
  await checkView('after a click outside the window');
  // (their total: the second throw follows the first within reach of a ground merge about one time in ten, as in the game)
  assert.equal(items('cobblestone').reduce((n, e) => n + e.item.count, 0), 64, 'a left click outside throws the rest');
  inv().updateSlot(20, new Item(id('dirt'), 10));
  await settle();
  await bot.clickWindow(20, 0, 4);
  await bot.clickWindow(20, 1, 4);
  await settle();
  assert.equal(inv().slots[20], null);
  assert.equal(items('dirt').reduce((n, e) => n + e.item.count, 0), 10, 'Q and Ctrl+Q preserve the thrown total, including ground merges');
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

  // ---- the game's autosave: every 6000 ticks of the server, a paused game counting none (the ticks left set low here)
  assert.equal(serv.autosaveInterval, 6000, 'an autosave every 6000 ticks (5 minutes)');
  const saves = [];
  let next = 0;
  serv.on('saving', (on) => { saves.push(on); if (on) next = serv.ticksUntilAutosave; });
  serv.pause();
  serv.ticksUntilAutosave = 3;
  await sleep(400);
  assert.deepEqual(saves, [], 'no autosave while paused');
  serv.resume();
  await until('the autosave after 3 ticks', () => saves.length === 2);
  assert.deepEqual(saves, [true, false], 'one save, said as it starts and ends (the "Saving world" indicator)');
  assert.ok(next > 5990, `the next one 6000 ticks later (${next} left as it starts)`);
  assert.equal(serv.isSaving, false);

  // ---- saved, loaded again: the same inventory, its stacks with their data — a worn tool (its wear sent to the client:
  // its durability bar), an anvil's name and enchantments, a potion's kind —, in a chest too; the level beside the points
  const sword = new Item(id('diamond_sword'), 1), part = (item, type) => item?.componentMap.get(type)?.data;
  inv().updateSlot(36, sword); player.heldItemSlot = 0;
  assert.equal(player.damageHeldItem(3), false);
  await until('the sword\'s wear on the client', () => bot.inventory.slots[36]?.durabilityUsed === 3);
  sword.enchants = [{ name: 'sharpness', lvl: 5 }];
  const setPart = (item, type, data) => { item.components.push({ type, data }); item.componentMap.set(type, item.components.at(-1)); };
  setPart(sword, 'custom_name', req('prismarine-nbt').comp({ text: req('prismarine-nbt').string('Épée 🎮') }));
  const brew = new Item(id('potion'), 1); setPart(brew, 'potion_contents', { potionId: 25, customEffects: [] });
  inv().updateSlot(37, brew);
  await serv.containers.setSlot(player.world, chestPos, 'chest', 27, 5, sword);
  player.setXp(1400);
  const contents = () => player.inventory.slots.map((s) => (s ? `${s.name}x${s.count}` : '')).join(',');
  const before = contents();
  // (the creatures and what lies on the ground, out of its reach; the chunks nothing changed since they were made, known)
  const far = player.position.offset(12, 0, 12), creatures = () => Object.values(serv.entities).filter((e) => ['cow', 'fox'].includes(e.name) || e.item?.name === 'bone').map((e) => `${e.name} ${e.item?.count ?? e.health}`).sort();
  for (const name of ['cow', 'fox']) serv.spawnMob(serv.mcData.entitiesByName[name].id, serv.overworld, far.clone()).health = 7;
  serv.dropItem(serv.overworld, far, 'bone', 3);
  await settle();
  assert.deepEqual(creatures(), ['cow 7', 'fox 7', 'item 3']);
  await serv.saveEverything();
  await stop();
  await sleep(300);
  ({ serv, bot, player, stop } = await start(world));
  await settle();
  assert.equal(contents(), before, 'the inventory is the same after the world is loaded again');
  for (const [where, saved] of [['the inventory', inv().slots[36]], ['a chest', (await serv.containers.itemsOf(player.world, chestPos, 27))[5]]]) {
    assert.equal(saved?.durabilityUsed, 3, `${where}: the sword as worn as it was`);
    assert.deepEqual(saved.enchants, [{ name: 'sharpness', lvl: 5 }], `${where}: its enchantment`);
    // (a plain text read back in the network's plain form, a string, as the game sends it)
    assert.equal(part(saved, 'custom_name')?.value, 'Épée 🎮', `${where}: its name`);
  }
  assert.equal(part(inv().slots[37], 'potion_contents')?.potionId, 25, 'the potion the one it was');
  const savedPlayer = (await req('prismarine-nbt').parse(fs.readFileSync(path.join(world, 'level.dat')))).parsed.value.Data.value.Player.value;
  assert.deepEqual([savedPlayer.XpLevel.value, savedPlayer.XpP.value > 0, savedPlayer.XpTotal.value], [30, true, 1400], 'the level and the bar beside the points, as the game reads them');

  await until('the creatures and the stack on the ground back', () => creatures().length === 3);
  assert.deepEqual(creatures(), ['cow 7', 'fox 7', 'item 3']);
  const land = await serv.overworld.getColumn(60, 60);
  assert.equal(Number(land.lastUpdate[0] || land.lastUpdate[1]), 0, 'a chunk just made is marked as such');
  await serv.setBlock(serv.overworld, player.position.offset(960 - player.position.x, 0, 960 - player.position.z).floored(), 1);
  assert.notEqual(Number(land.lastUpdate[1]), 0, 'until a block of it changes');
  // (the Nether left while its chunks are still coming: none is sent after the way back, its height is not the Overworld's)
  const unread = [], home = player.position.clone();
  bot.on('error', (e) => unread.push(e.message));
  void player.changeWorld(serv.netherworld, { dimension: -1, position: home.offset(160, 60, 0) });
  for (let i = 0; i < 2000 && !(player.world === serv.netherworld && Object.keys(player.loadedChunks).length); i++) await sleep(1);
  void player.changeWorld(serv.overworld, { dimension: 0, position: home });
  await until('the Overworld around the player again', () => player.world === serv.overworld && Object.keys(player.loadedChunks).length >= 9);
  await settle();
  assert.deepEqual(unread, [], 'a dimension left at once: every chunk the client gets is one of the world it is in');

  // ---- the page closed without leaving the world (no save, no quit): a block mined and its item taken come back
  // together — the players' data written again a second after the world's changed chunks or the inventory
  const minedAt = player.position.floored().offset(2, -1, 0);
  const emeraldsBefore = total('emerald');
  await serv.setBlock(player.world, minedAt, 0);
  player.inventory.updateSlot(player.inventory.firstEmptyInventorySlot(), new Item(id('emerald'), 1));
  await until('the chunk and the player written', async () => {
    // (a file being written reads short: not yet)
    const dat = await req('prismarine-nbt').parse(fs.readFileSync(path.join(world, 'level.dat'))).catch(() => null);
    const slots = dat?.parsed.value.Data.value.Player?.value.Inventory?.value.value ?? [];
    return slots.some((s) => String(s.id?.value).endsWith('emerald'));
  }, 5000);
  // (abandoned: its timers stopped, nothing more written — as a closed page's: no player left for a flush still to come)
  serv.timerManager.cleanup();
  for (const w of Object.values(serv.worlds)) w.stopSaving();
  serv.players.length = 0;
  bot.end();
  ({ serv, bot, player, stop } = await start(world));
  await settle();
  assert.equal((await player.world.getBlock(minedAt)).type, 0, 'the block mined is still gone');
  assert.equal(total('emerald'), emeraldsBefore + 1, 'and its item is in the inventory');
  await stop();
  await survival();
  await worldSettings();
  await acknowledgements();
  await protocolFixes();
  await packedSections();
  await signsBooksBlockEntities();
  await olderVersions();
}

/**
 * Signs, books and block entities as the game has them, then all of it saved and loaded again: every wood's sign placed
 * as the game places it (standing turned to the player, on a wall, hanging under a block and beside one), its editor on
 * the front, then the back from behind; formatting codes stripped, a line refused from a player the editor was not opened
 * for; a dye, glow ink and honeycomb on the side faced, no editor on a waxed sign; a book and quill written then signed,
 * opened; a lectern given the book, its screen, its pages turned; a banner's patterns and a shulker box's contents placed
 * from their stacks and kept when broken; a jukebox's disc played, a chiseled bookshelf's book in the slot clicked, a
 * decorated pot's sherds and items; a wall sign dug in survival drops its sign. Then a stack of each data component (the
 * game's own components on other items, as item-components.mjs has them) in barrels and the inventory: every one the same
 * after the world is loaded again. Then blown up: a full shulker box drops whole, what it holds in it, nothing spilt; a
 * lectern's book and a jukebox's disc fall out.
 */
async function signsBooksBlockEntities() {
  const world = path.join(scratch, 'signs');
  let { serv, bot, player, stop } = await start(world);
  const nbt = req('prismarine-nbt');
  const Item = serv.PrismarineItem, mcData = serv.mcData;
  const id = (name) => mcData.itemsByName[name].id;
  const inv = () => player.inventory;
  const packets = [];
  for (const name of ['open_sign_entity', 'open_book', 'open_window', 'craft_progress_bar', 'world_event', 'tile_entity_data'])
    bot._client.on(name, (p) => packets.push({ name, p }));
  const last = (name) => packets.findLast((x) => x.name === name)?.p;
  const hold = async (name, count = 1, components) => {
    const item = new Item(id(name), count);
    if (components) { item.components = components; item.componentMap = new Map(components.map((c) => [c.type, c])); }
    inv().updateSlot(36, item); player.heldItemSlot = 0;
    await settle();
  };
  let sequence = 1;
  const click = async (pos, direction, cursor = { x: 0.5, y: 0.5, z: 0.5 }) => {
    bot._client.write('block_place', { hand: 0, location: pos, direction, cursorX: cursor.x, cursorY: cursor.y, cursorZ: cursor.z, insideBlock: false, sequence: sequence++ });
    await settle(); await settle();
  };
  const blockAt = (pos) => player.world.getBlock(pos), entityAt = (pos) => serv.blockEntityAt(player.world, pos);
  const lines = (side) => side?.value?.messages?.value?.value;
  const ground = player.position.floored().offset(0, -1, 0), at = (dx, dz, dy = 0) => ground.offset(dx, dy, dz);
  const state = (name, props) => serv.PrismarineBlock.fromProperties(name, props, 0).stateId;
  player.yaw = 128; player.pitch = 0; // (looking north)

  // ---- a standing sign, its two sides; dye, glow ink, wax
  const signAt = at(0, -2, 1);
  await hold('oak_sign', 3);
  await click(at(0, -2), 1, { x: 0.5, y: 1, z: 0.5 });
  assert.deepEqual([(await blockAt(signAt)).name, (await blockAt(signAt)).getProperties().rotation], ['oak_sign', '0'], 'a standing sign turned to the player who looks north');
  assert.deepEqual(last('open_sign_entity'), { location: { x: signAt.x, y: signAt.y, z: signAt.z }, isFrontText: true }, 'its editor on the front');
  bot._client.write('update_sign', { location: signAt, isFrontText: true, text1: 'Bonjour', text2: '§4rouge', text3: '', text4: 'é 🎮' });
  await settle();
  assert.deepEqual(lines((await entityAt(signAt)).front_text), ['"Bonjour"', '"rouge"', '""', '"é 🎮"'], 'the front written, formatting codes stripped');
  bot._client.write('update_sign', { location: signAt, isFrontText: true, text1: 'X', text2: '', text3: '', text4: '' });
  await settle();
  assert.equal(lines((await entityAt(signAt)).front_text)[0], '"Bonjour"', 'no line from a player whose editor is closed');
  const front = player.position.clone();
  player.position = signAt.offset(0.5, 0, -2.5);
  await hold('stick');
  await click(signAt, 3);
  assert.equal(last('open_sign_entity').isFrontText, false, 'from behind: the back');
  bot._client.write('update_sign', { location: signAt, isFrontText: false, text1: 'Au dos', text2: '', text3: '', text4: '' });
  await settle();
  player.position = front;
  await hold('red_dye', 2);
  await click(signAt, 3);
  await hold('glow_ink_sac');
  await click(signAt, 3);
  await hold('honeycomb');
  await click(signAt, 3);
  const sign = await entityAt(signAt);
  assert.deepEqual([sign.front_text.value.color.value, sign.front_text.value.has_glowing_text.value, sign.back_text.value.has_glowing_text.value, sign.is_waxed.value],
    ['red', 1, 0, 1], 'the front dyed and glowing, the back not; waxed');
  assert.ok(packets.some((x) => x.name === 'world_event' && x.p.effectId === 3003), 'waxed (level event 3003)');
  const editors = packets.filter((x) => x.name === 'open_sign_entity').length;
  await hold('stick');
  await click(signAt, 3);
  assert.equal(packets.filter((x) => x.name === 'open_sign_entity').length, editors, 'no editor on a waxed sign');
  await settle();
  assert.equal(bot.blockAt(signAt)?.name, 'oak_sign', 'the client sees the sign it used still (a block change of its state, not of its id)');
  // ---- on a wall, hanging under a block, hanging beside it
  const wall = at(2, -2, 1), ceiling = at(-2, -2, 3);
  await serv.setBlock(player.world, wall, mcData.blocksByName.stone.defaultState);
  await serv.setBlock(player.world, ceiling, mcData.blocksByName.stone.defaultState);
  await hold('spruce_sign');
  await click(wall, 3, { x: 0.5, y: 0.5, z: 1 });
  await hold('cherry_hanging_sign');
  await click(ceiling, 0, { x: 0.5, y: 0, z: 0.5 });
  bot._client.write('update_sign', { location: ceiling.offset(0, -1, 0), isFrontText: true, text1: 'Suspendu', text2: '', text3: '', text4: '' });
  await settle();
  await hold('bamboo_hanging_sign');
  await click(ceiling, 4, { x: 0, y: 0.5, z: 0.5 });
  assert.deepEqual([(await blockAt(wall.offset(0, 0, 1))).name, (await blockAt(ceiling.offset(0, -1, 0))).name, (await blockAt(ceiling.offset(-1, 0, 0))).name],
    ['spruce_wall_sign', 'cherry_hanging_sign', 'bamboo_wall_hanging_sign']);
  // (minecraft-data has no loot for a wall sign, torch, banner or head: the dig failed, the block left there)
  const items = () => Object.values(serv.entities).filter((e) => e.name === 'item');
  const dig = async (pos, face = 1) => {
    bot._client.write('block_dig', { status: 0, location: pos, face, sequence: sequence++ });
    await settle();
    bot._client.write('block_dig', { status: 2, location: pos, face, sequence: sequence++ });
    await settle(); await settle();
  };
  let before = new Set(items());
  await dig(wall.offset(0, 0, 1), 3);
  assert.deepEqual([(await blockAt(wall.offset(0, 0, 1))).name, (await entityAt(wall.offset(0, 0, 1))) ?? null, items().filter((e) => !before.has(e)).map((e) => e.item.name)],
    ['air', null, ['spruce_sign']], 'a wall sign dug in survival: its sign dropped, its block entity gone');
  for (const e of items()) e.destroy();

  // ---- a book and quill written, signed, opened
  await hold('writable_book');
  bot._client.write('edit_book', { hand: 0, pages: ['Page une', 'Deux'] });
  await settle();
  assert.deepEqual(inv().slots[36].componentMap.get('writable_book_content').data.pages.map((p) => p.content), ['Page une', 'Deux']);
  bot._client.write('edit_book', { hand: 0, pages: ['Page une', 'Deux', 'Trois'], title: 'Mon livre' });
  await settle();
  const book = inv().slots[36], content = book.componentMap.get('written_book_content')?.data;
  assert.deepEqual([book.name, content?.rawTitle, content?.author, content?.pages.length, content?.resolved], ['written_book', 'Mon livre', 'Testeur', 3, true], 'signed: a written book');
  bot._client.write('use_item', { hand: 0, sequence: sequence++, rotation: { x: 180, y: 0 } });
  await settle();
  assert.deepEqual(last('open_book'), { hand: 0 }, 'a written book opens');
  // ---- a lectern: the book on it, its screen, a page turned
  const lectern = at(1, -3, 1);
  await serv.setBlock(player.world, lectern, state('lectern', { facing: 'south', has_book: false, powered: false }));
  await click(lectern, 1);
  assert.equal((await blockAt(lectern)).getProperties().has_book, true, 'the book on the lectern');
  await click(lectern, 1);
  assert.equal(last('open_window')?.inventoryType, 17, 'its screen');
  bot._client.write('enchant_item', { windowId: last('open_window').windowId, enchantment: 2 });
  await settle();
  assert.equal(last('craft_progress_bar')?.value, 1, 'the next page');
  bot._client.write('close_window', { windowId: last('open_window').windowId });

  // ---- a banner's patterns and a shulker box's contents, from their stacks; the box broken keeps them
  await hold('red_banner', 1, [{ type: 'banner_patterns', data: { layers: [{ pattern: { patternId: 4 }, colorId: 15 }] } }, { type: 'custom_name', data: nbt.string('Drapeau') }]);
  const banner = at(3, -1, 1);
  await click(at(3, -1), 1, { x: 0.5, y: 1, z: 0.5 });
  assert.equal((await entityAt(banner)).patterns.value.value[0].pattern.value, 'minecraft:creeper', 'the banner\'s pattern');
  const dirt = { itemCount: 5, itemId: id('dirt'), addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] };
  await hold('blue_shulker_box', 1, [{ type: 'container', data: { contents: [dirt, { itemCount: 0 }, { ...dirt, itemId: id('written_book'), itemCount: 1, components: book.components, addedComponentCount: 1 }] } }]);
  const box = at(-3, -1, 1);
  await click(at(-3, -1), 1, { x: 0.5, y: 1, z: 0.5 });
  before = new Set(items());
  await dig(box);
  const dropped = items().filter((e) => !before.has(e));
  assert.deepEqual(dropped.map((e) => [e.item.name, e.item.componentMap.get('container')?.data.contents.filter((x) => x.itemCount).length]), [['blue_shulker_box', 2]], 'the box drops alone, its contents in it');
  for (const e of dropped) e.destroy();
  // ---- a jukebox, a chiseled bookshelf, a decorated pot
  const jukebox = at(-1, -4, 1), shelf = at(2, -4, 1), pot = at(-2, -4, 1);
  await serv.setBlock(player.world, jukebox, mcData.blocksByName.jukebox.defaultState);
  await hold('music_disc_cat');
  await click(jukebox, 1);
  assert.ok((await blockAt(jukebox)).getProperties().has_record && packets.some((x) => x.name === 'world_event' && x.p.effectId === 1010), 'the disc played');
  await serv.setBlock(player.world, shelf, state('chiseled_bookshelf', { facing: 'south', ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`slot_${i}_occupied`, false])) }));
  await hold('enchanted_book', 1, [{ type: 'stored_enchantments', data: { enchantments: [{ id: 22, level: 1 }], showInTooltip: true } }]);
  await click(shelf, 3, { x: 0.8, y: 0.8, z: 1 });
  assert.equal((await blockAt(shelf)).getProperties().slot_2_occupied, true, 'the book in the slot clicked (top right)');
  await hold('decorated_pot', 1, [{ type: 'pot_decorations', data: { decorations: [id('angler_pottery_sherd'), id('brick'), id('heart_pottery_sherd'), id('brick')] } }]);
  await click(at(-2, -4), 1, { x: 0.5, y: 1, z: 0.5 });
  await hold('emerald', 3);
  await click(pot, 1);
  await click(pot, 1);
  assert.equal((await entityAt(pot)).item.value.count.value, 2, 'two emeralds in the pot');

  // ---- a stack of each data component, in barrels and in the inventory
  const cases = path.join(path.dirname(fileURLToPath(import.meta.url)), 'squid-check-components.json');
  const stacks = JSON.parse(fs.readFileSync(cases, 'utf8')).map((slot) => Item.fromNotch(slot));
  const barrels = [at(4, -4, 1), at(5, -4, 1), at(6, -4, 1)];
  for (const pos of barrels) await serv.setBlock(player.world, pos, mcData.blocksByName.barrel.defaultState);
  const where = (i) => (i < 81 ? [barrels[Math.floor(i / 27)], i % 27] : [undefined, 9 + i - 81]);
  for (let i = 0; i < stacks.length; i++) {
    const [barrel, slot] = where(i);
    if (barrel) await serv.containers.setSlot(player.world, barrel, 'barrel', 27, slot, stacks[i]);
    else inv().updateSlot(slot, stacks[i]);
  }
  await serv.saveEverything();
  await stop();
  await sleep(300);
  ({ serv, bot, player, stop } = await start(world));
  bot._client.on('tile_entity_data', (p) => packets.push({ name: 'loaded', p }));
  await settle(); await settle();
  const again = await serv.blockEntityAt(player.world, signAt);
  assert.deepEqual([lines(again.front_text), lines(again.back_text)[0], again.front_text.value.color.value, again.front_text.value.has_glowing_text.value, again.is_waxed.value],
    [['"Bonjour"', '"rouge"', '""', '"é 🎮"'], '"Au dos"', 'red', 1, 1], 'the sign as it was');
  assert.equal(bot.blockAt(signAt)?.entity?.value?.front_text?.value?.messages?.value?.value?.[0], '"Bonjour"', 'and its text sent with its chunk');
  const kept = async (pos) => serv.blockEntityAt(player.world, pos);
  assert.equal(lines((await kept(ceiling.offset(0, -1, 0))).front_text)[0], '"Suspendu"', 'the hanging sign as it was');
  assert.deepEqual([(await kept(lectern)).Page.value, (await kept(lectern)).Book.value.components.value['minecraft:written_book_content'].value.title.value.raw.value], [1, 'Mon livre'], 'the lectern\'s book and page');
  assert.equal((await kept(banner)).patterns.value.value.length, 1, 'the banner\'s pattern');
  assert.equal((await kept(jukebox)).RecordItem.value.id.value, 'minecraft:music_disc_cat', 'the jukebox\'s disc');
  assert.equal((await kept(shelf)).Items.value.value[0].Slot.value, 2, 'the bookshelf\'s book');
  assert.equal((await kept(pot)).sherds.value.value[0], 'minecraft:angler_pottery_sherd', 'the pot\'s sherds');
  const held = [];
  for (const pos of barrels) held.push(...await serv.containers.itemsOf(player.world, pos, 27));
  // (a stack as data: its components in any order; a jukebox song by its id or its key, the same one)
  const songs = mcData.loginPacket.dimensionCodec['minecraft:jukebox_song'].entries.map((e) => e.key);
  const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => !(k === 'name' && v[k] === '')).map((k) => [k, canon(v[k])])) : v);
  const form = (item) => {
    if (!item) return null;
    const n = Item.toNotch(item);
    const components = [...n.components].sort((a, b) => (a.type < b.type ? -1 : 1)).map((c) => (c.type === 'jukebox_playable' ? { ...c, data: { ...c.data, hasHolder: undefined, song: c.data.hasHolder ? songs[c.data.song.songId] : c.data.song } } : c));
    return JSON.stringify(canon({ ...n, components, removeComponents: n.removeComponents.map((c) => c.type ?? c).sort() }));
  };
  const changed = stacks.flatMap((stack, i) => (form(i < 81 ? held[i] : inv().slots[where(i)[1]]) === form(stack) ? [] : [form(stack).slice(0, 200)]));
  assert.deepEqual(changed, [], `every stack as it was after the world is loaded again (${changed.length} of ${stacks.length} changed)`);

  // ---- blown up (ServerExplosion: the loot of each block with its block entity, then what it held thrown out), each far
  // from the others (an explosion destroys the items around it): a full shulker box drops whole, its contents in it —
  // its loot table has no explosion condition —, nothing spilt; a lectern's book and a jukebox's disc fall out
  const blown = async (pos) => {
    const was = new Set(items());
    await serv.explode(player.world, pos.offset(0.5, 0.5, 0.5), 3);
    await settle();
    return items().filter((e) => !was.has(e) && !['dirt', 'grass_block'].includes(e.item.name)).map((e) => e.item);
  };
  const boxAgain = at(10, 10, 1), lecternAgain = at(-10, 10, 1), jukeboxAgain = at(10, -12, 1);
  await hold('blue_shulker_box', 1, [{ type: 'container', data: { contents: [dirt, { ...dirt, itemId: id('diamond'), itemCount: 7 }] } }]);
  await click(at(10, 10), 1, { x: 0.5, y: 1, z: 0.5 });
  assert.deepEqual((await blown(boxAgain)).map((i) => [i.name, i.componentMap?.get('container')?.data.contents.filter((x) => x.itemCount).map((x) => x.itemCount)]),
    [['blue_shulker_box', [5, 7]]], 'a full shulker box blown up: it alone, what it held in it');
  await serv.setBlock(player.world, lecternAgain, state('lectern', { facing: 'south', has_book: false, powered: false }));
  await hold('written_book', 1, book.components);
  await click(lecternAgain, 1);
  await serv.setBlock(player.world, jukeboxAgain, mcData.blocksByName.jukebox.defaultState);
  await hold('music_disc_cat');
  await click(jukeboxAgain, 1);
  assert.deepEqual([(await blockAt(lecternAgain)).getProperties().has_book, (await blockAt(jukeboxAgain)).getProperties().has_record], [true, true]);
  const fell = [...await blown(lecternAgain), ...await blown(jukeboxAgain)].map((i) => i.name).filter((n) => n !== 'lectern' && n !== 'jukebox');
  assert.deepEqual(fell, ['written_book', 'music_disc_cat'], 'a lectern\'s book and a jukebox\'s disc blown up fall out');
  // ---- a furnace blown up: what it held thrown out, its block entity gone with it (AbstractFurnaceBlock.onRemove:
  // Containers.dropContents) — a furnace placed there again is empty
  const furnaceAgain = at(-10, -12, 1);
  await serv.setBlock(player.world, furnaceAgain, mcData.blocksByName.furnace.defaultState);
  serv.containers.writeSlots(await serv.containers.entityAt(player.world, furnaceAgain, 'furnace'),
    [new Item(id('raw_iron'), 4), new Item(id('coal'), 3), new Item(id('iron_ingot'), 2)]);
  const thrown = (await blown(furnaceAgain)).map((i) => `${i.name} x${i.count}`).filter((n) => !n.startsWith('furnace')).sort();
  assert.deepEqual([thrown, (await entityAt(furnaceAgain)) ?? null], [['coal x3', 'iron_ingot x2', 'raw_iron x4'], null], 'a furnace blown up: its items thrown out, its block entity gone');
  await serv.setBlock(player.world, furnaceAgain, mcData.blocksByName.furnace.defaultState);
  assert.deepEqual(serv.containers.readSlots(await serv.containers.entityAt(player.world, furnaceAgain, 'furnace'), 3), [null, null, null], 'a furnace placed there again is empty');
  await stop();
}

/**
 * Worlds of older versions (1.16.5: one-sided signs, a chunk's block entities in its TileEntities; 1.20.4: two sides, no
 * item components): a full shulker box dug in survival spills what it held beside it (its item cannot keep it before
 * 1.20.5); a sign placed opens its editor, its line kept; a block used on it is placed beside it before 1.20, reopens
 * the editor from 1.20 — no error either way; the sign's line as it was after the world is loaded again.
 */
async function olderVersions() {
  for (const version of ['1.16.5', '1.20.4']) {
    const world = path.join(scratch, `older-${version}`);
    let { serv, bot, player, stop } = await start(world, { version });
    const Item = serv.PrismarineItem, mcData = serv.mcData, id = (name) => mcData.itemsByName[name].id;
    const ground = player.position.floored().offset(0, -1, 0), at = (dx, dz, dy = 0) => ground.offset(dx, dy, dz);
    const items = () => Object.values(serv.entities).filter((e) => e.name === 'item');
    let sequence = 1;
    const hold = async (name) => { player.inventory.updateSlot(36, new Item(id(name), 1)); player.heldItemSlot = 0; await settle(); };
    const click = async (pos, direction, cursor) => {
      bot._client.write('block_place', { hand: 0, location: pos, direction, cursorX: cursor.x, cursorY: cursor.y, cursorZ: cursor.z, insideBlock: false, sequence: sequence++ });
      await settle(); await settle();
    };
    // ---- a full shulker box dug
    const box = at(2, 2, 1);
    await serv.setBlock(player.world, box, mcData.blocksByName.white_shulker_box.defaultState);
    await serv.containers.setSlot(player.world, box, 'white_shulker_box', 27, 0, new Item(id('diamond'), 7));
    const before = new Set(items());
    bot._client.write('block_dig', { status: 0, location: box, face: 1, sequence: sequence++ });
    await settle();
    bot._client.write('block_dig', { status: 2, location: box, face: 1, sequence: sequence++ });
    await settle(); await settle();
    assert.deepEqual(items().filter((e) => !before.has(e)).map((e) => `${e.item.name} ${e.item.count}`).sort(), ['diamond 7', 'white_shulker_box 1'],
      `${version}: a full shulker box dug, what it held beside it`);
    // ---- a sign
    const signAt = at(0, -2, 1), opened = [];
    bot._client.on('open_sign_entity', (p) => opened.push(p));
    player.yaw = 128; player.pitch = 0; // (looking north: the sign faces the player)
    await hold('oak_sign');
    await click(at(0, -2), 1, { x: 0.5, y: 1, z: 0.5 });
    assert.equal(opened.length, 1, `${version}: the sign's editor`);
    bot._client.write('update_sign', { location: signAt, isFrontText: true, text1: 'Bonjour', text2: '', text3: '', text4: '' });
    await settle();
    await hold('stone');
    await click(signAt, 3, { x: 0.5, y: 0.5, z: 1 });
    const twoSided = version === '1.20.4';
    assert.deepEqual([opened.length, (await player.world.getBlock(signAt.offset(0, 0, 1))).name], twoSided ? [2, 'air'] : [1, 'stone'],
      `${version}: a block used on the sign ${twoSided ? 'reopens its editor' : 'is placed beside it'}`);
    await serv.saveEverything();
    await stop();
    await sleep(300);
    ({ serv, bot, player, stop } = await start(world, { version }));
    const sign = await serv.blockEntityAt(player.world, signAt);
    assert.equal(twoSided ? sign?.front_text?.value.messages.value.value[0] : sign?.Text1?.value, twoSided ? '"Bonjour"' : '{"text":"Bonjour"}',
      `${version}: the sign's line after the world is loaded again`);
    await stop();
  }
}

/** A section built in over four visits, its palette grown past 32 blocks then, loaded again, past 256 — it has none then —: each
 * block as it was placed at every visit, its properties too (snow's layers, a repeater's delay), and saved in as many
 * longs as the game reads (one more, and it refuses the chunk: an exported world loses it). */
async function packedSections() {
  const world = path.join(scratch, 'packed'), { inflateSync } = await import('node:zlib'), nbt = req('prismarine-nbt'), { Vec3 } = req('vec3');
  const placed = []; let chunk;
  for (const names of [/^(snow|repeater|candle)$/, /_planks$|_wool$/, /^note_block$/, /^$/]) {
    const { serv, player, stop } = await start(world);
    chunk ??= player.position.floored().scaled(1 / 16).floored();
    for (const [at, state] of placed) assert.equal(await serv.overworld.getBlockStateId(at), state, `${serv.PrismarineBlock.fromStateId(state, 0).name} (state ${state}) as it was placed, of ${placed.length}`);
    const states = serv.mcData.blocksArray.filter((b) => names.test(b.name)).flatMap((b) => Array.from({ length: b.maxStateId - b.minStateId + 1 }, (_, i) => b.minStateId + i)).slice(0, 250);
    for (const state of states) {
      const n = placed.length, at = new Vec3(chunk.x * 16 + n % 16, 40, chunk.z * 16 + (n >> 4 & 15)).offset(0, n >> 8, 0);
      await serv.overworld.setBlockStateId(at, state);
      placed.push([at, state]);
    }
    await serv.saveEverything();
    await stop();
    await sleep(300);
  }
  const sizes = [];
  for (const file of fs.readdirSync(path.join(world, 'region'))) {
    const region = fs.readFileSync(path.join(world, 'region', file));
    for (let i = 0; i < 1024 && region.length; i++) {
      const at = (region.readUInt32BE(i * 4) >>> 8) * 4096; if (!at) continue;
      for (const { block_states: { palette, data } } of nbt.simplify(nbt.parseUncompressed(inflateSync(region.subarray(at + 5, at + 4 + region.readUInt32BE(at))))).sections)
        if (palette.length > 1) sizes.push([palette.length, data.length, Math.ceil(4096 / Math.floor(64 / Math.max(4, Math.ceil(Math.log2(palette.length)))))]);
    }
  }
  assert.ok(sizes.some(([blocks]) => blocks > 256), 'a section of more than 256 blocks');
  assert.deepEqual(sizes.filter(([, longs, read]) => longs !== read), [], 'each section saved in the longs the game reads');
  // (the formats before 1.18, of a world made in an older version)
  for (const version of ['1.13.2', '1.16.5']) {
    const folder = path.join(scratch, version), Chunk = req('prismarine-chunk')(version), column = new Chunk(), at = (i) => new Vec3(i & 15, 20, i >> 4);
    fs.mkdirSync(folder);
    for (let i = 0; i < 256; i++) column.setBlockStateId(at(i), i * 20);
    column.setBlockStateId(at(0), 33);
    const anvil = new (req('prismarine-provider-anvil').Anvil(version))(folder);
    await anvil.save(0, 0, column);
    const back = await anvil.load(0, 0);
    await anvil.close();
    for (let i = 0; i < 256; i++) assert.equal(back.getBlockStateId(at(i)), i ? i * 20 : 33, `${version}: a section of 257 blocks`);
  }
  await lostSection(world, chunk);
}

/** The section the player stands in as the client saved one past 256 blocks before (one block without a name: the world could
 * never be opened again): the land made again, a chest there with what it held, said once. A generator that fails first
 * (as one closed while the world is left) leaves it lost in the save, with what the player built in its air, whatever is saved. */
async function lostSection(world, chunk) {
  const { Vec3 } = req('vec3'), Item = req('prismarine-item')(VERSION), chestAt = new Vec3(chunk.x * 16 + 2, 6, chunk.z * 16 + 2), builtAt = chestAt.offset(3, -5, 0);
  let { serv, player, stop } = await start(world);
  await serv.setBlockType(serv.overworld, chestAt, serv.mcData.blocksByName.chest.id);
  // (left standing on the chest: the room made for a player whose surroundings come back must not take it)
  player.position = chestAt.offset(0.5, 0.875, 0.5);
  await serv.containers.setSlot(serv.overworld, chestAt, 'chest', 27, 4, new Item(serv.mcData.itemsByName.diamond.id, 5));
  await serv.saveEverything();
  await stop();
  await sleep(300);
  const anvil = new (req('prismarine-provider-anvil').Anvil(VERSION))(path.join(world, 'region'));
  const saved = await anvil.loadRaw(chunk.x, chunk.z);
  saved.value.sections.value.value.find((section) => section.Y.value === 0).block_states.value = { palette: { type: 'list', value: { type: 'compound', value: [{ Name: { type: 'string', value: 'minecraft:' }, Properties: { type: 'compound', value: {} } }] } } };
  await anvil.saveRaw(chunk.x, chunk.z, saved);
  await anvil.close();
  const land = ['bedrock', 'dirt', 'grass_block', 'air'], none = ['air', 'air', 'air', 'air'];
  const fails = (serv) => { serv.overworld.chunkGenerator = async () => { throw new Error('worldgen pipeline closed'); }; };
  for (const [before, said, there] of [[fails, [[chunk.x, chunk.z, [0], false]], none], [undefined, [[chunk.x, chunk.z, [0], true]], land], [undefined, [], land]]) {
    ({ serv, player, stop } = await start(world, {}, before));
    assert.ok(player.position.floored().equals(chestAt), 'the player back on the chest');
    const name = async (pos) => (await serv.overworld.getBlock(pos)).name;
    assert.deepEqual(serv.restored, said, 'the section made again, once, when its generator can');
    assert.deepEqual(await Promise.all([0, 1, 4, 5].map((y) => name(new Vec3(chunk.x * 16 + 9, y, chunk.z * 16 + 9)))), there, 'the land its generator makes');
    assert.deepEqual([await name(chestAt), (await serv.containers.itemsOf(serv.overworld, chestAt, 27))[4]?.count], ['chest', 5], 'the chest and its items');
    if (before) await serv.setBlockType(serv.overworld, builtAt, serv.mcData.blocksByName.gold_block.id); // (the chunk saved meanwhile)
    assert.equal(await name(builtAt), 'gold_block', 'what was built there while it was lost');
    await serv.saveEverything();
    await stop();
    await sleep(300);
  }
}

/** Survival in a Normal world: hunger, food, potions, an explosion, death, rules, weather, time. */
async function survival() {
  const world = path.join(scratch, 'survival');
  let { serv, bot, player, stop } = await start(world, { difficulty: 2 });
  const nbt = req('prismarine-nbt');
  const Item = serv.PrismarineItem;
  const id = (name) => serv.mcData.itemsByName[name].id;
  const inv = () => player.inventory;
  // (what the client was told, as the game's translation keys)
  const said = [];
  bot._client.on('system_chat', (p) => said.push(p.content?.type ? nbt.simplify(p.content) : p.content));
  // (a refusal in red, or as CommandSourceStack.sendFailure sends it: in the `extra` of an empty red text)
  const lastSaid = (key) => said.findLast((c) => c?.translate === key || c?.extra?.[0]?.translate === key);
  const command = async (text) => { bot._client.write('chat_command', { command: text }); await settle(); };
  const respawn = () => bot._client.write('client_command', { actionId: 0, payload: 0 });
  const effect = (name) => player.effects[serv.mcData.effectsByName[name].id];

  // ---- hunger: sprinting costs 0.1 a metre, past 4 a point of food once saturation is gone; a full bar heals
  assert.equal(serv.difficulty, 2);
  assert.deepEqual([player.food, player.foodSaturation], [20, 5], 'a new player: 20 food, 5 saturation');
  player.foodSaturation = 0;
  const from = player.position.clone();
  bot._client.write('entity_action', { entityId: player.id, actionId: 3, jumpBoost: 0 });
  // (onGround only in the 1.21.2+ flags, as a serialized packet — a LAN guest's — has it)
  for (let i = 1; i <= 45; i++) bot._client.write('position', { x: from.x + i * 0.9, y: from.y, z: from.z, flags: { onGround: true, hasHorizontalCollision: false } });
  await until('a point of food gone after 40 m of sprinting', () => player.food === 19);
  await until('the client sees it', () => bot.food === 19);
  bot._client.write('entity_action', { entityId: player.id, actionId: 4, jumpBoost: 0 });
  player.food = 20;
  player.foodSaturation = 5;
  player.updateHealth(10);
  await until('a full food bar heals', () => player.health > 10 && bot.health > 10, 3000);
  await until('healing costs saturation', () => player.foodSaturation < 5);

  // ---- eating: 1.6 s, the food and saturation of the item, one eaten
  player.food = 10;
  player.foodSaturation = 0;
  inv().updateSlot(36, new Item(id('bread'), 2));
  await settle();
  const finished = new Promise((resolve) => bot._client.on('entity_status', (p) => { if (p.entityId === player.id && p.entityStatus === 9) resolve(); }));
  const started = Date.now();
  bot._client.write('use_item', { hand: 0, sequence: 0, rotation: { x: 0, y: 0 } });
  await within(finished, "the end of eating (entity event 9)");
  assert.ok(Date.now() - started >= 1400, 'eating takes 32 ticks');
  assert.deepEqual([player.food, player.foodSaturation, inv().slots[36]?.count], [15, 6, 1], 'bread: 5 food, 6 saturation, one eaten');

  // ---- a potion of regeneration (potion_contents id 31): its effect, the bottle back; poison never kills
  const potion = new Item(id('potion'), 1);
  potion.components.push({ type: 'potion_contents', data: { potionId: 31, customEffects: [] } });
  potion.componentMap.set('potion_contents', potion.components.at(-1));
  inv().updateSlot(36, potion);
  await settle();
  bot._client.write('use_item', { hand: 0, sequence: 0, rotation: { x: 0, y: 0 } });
  await until('the potion drunk', () => effect('Regeneration') && inv().slots[36]?.name === 'glass_bottle', 3000);
  assert.equal(effect('Regeneration').duration > 800, true, 'regeneration for 45 s');
  await command('effect clear @s');
  assert.ok(!effect('Regeneration') && lastSaid('commands.effect.clear.everything.success.single'), '/effect clear');
  player.updateHealth(2);
  await command('effect give @s minecraft:poison 3');
  assert.ok(lastSaid('commands.effect.give.success.single'), '/effect give, the game\'s syntax');
  await until('poison down to half a heart', () => player.health === 1, 3000);
  await sleep(1300);
  assert.equal(player.health, 1, 'poison never kills');
  await command('effect clear @s');

  // ---- an explosion: obsidian stands, stone does not, a chest spills its items
  const w = player.world;
  const at = player.position.floored().offset(8, 0, 0);
  await serv.setBlockType(w, at.offset(1, 0, 0), serv.mcData.blocksByName.obsidian.id);
  await serv.setBlockType(w, at.offset(0, 0, 1), serv.mcData.blocksByName.stone.id);
  // (a dry chest: a waterlogged one holds, as in the game — its water's resistance)
  await serv.setBlock(w, at.offset(-1, 0, 0), serv.PrismarineBlock.fromProperties('chest', { facing: 'north', type: 'single', waterlogged: false }, 0).stateId);
  await serv.containers.setSlot(w, at.offset(-1, 0, 0), 'chest', 27, 0, new Item(id('diamond'), 3));
  const boom = new Promise((resolve) => bot._client.once('explosion', resolve));
  await serv.explode(w, at.offset(0.5, 0.5, 0.5), 3);
  await within(boom, "the explosion packet");
  assert.equal((await w.getBlock(at.offset(1, 0, 0))).name, 'obsidian', 'obsidian resists');
  assert.equal((await w.getBlock(at.offset(0, 0, 1))).name, 'air', 'stone is blown up');
  assert.equal((await w.getBlock(at.offset(-1, 0, 0))).name, 'air', 'the chest is blown up');
  const thrown = (name) => Object.values(serv.entities).filter((e) => e.name === 'item' && e.item?.name === name);
  assert.equal(thrown('diamond').reduce((a, e) => a + e.item.count, 0), 3, 'and its items spill');
  for (const e of Object.values(serv.entities)) if (e.name === 'item') e.destroy();

  // ---- broken by hand, with the player's own packets: a hopper spills its items, a door's two halves give one door, a
  // redstone torch put on a block's side comes back (lost, doubled, or not broken at all once the redstone engine first
  // took the block changes over)
  const count = (name) => thrown(name).reduce((a, e) => a + e.item.count, 0) + inv().slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
  const dig = async (pos, sequence) => {
    bot._client.write('block_dig', { status: 0, location: pos, face: 1, sequence });
    bot._client.write('block_dig', { status: 2, location: pos, face: 1, sequence: sequence + 1 });
    await until(`the block at ${pos} broken by hand`, async () => (await w.getBlock(pos)).type === 0);
    await settle();
  };
  const hand = 36 + player.heldItemSlot;
  inv().updateSlot(hand, new Item(id('iron_pickaxe'), 1));
  const hopper = player.position.floored().offset(0, 0, 3);
  await serv.setBlockType(w, hopper, serv.mcData.blocksByName.hopper.id);
  await serv.containers.setSlot(w, hopper, 'hopper', 5, 0, new Item(id('diamond'), 7));
  await dig(hopper, 40);
  assert.deepEqual([count('hopper'), count('diamond')], [1, 7], 'a hopper broken: itself and its items');
  const doorHalf = (half) => serv.PrismarineBlock.fromProperties('oak_door', { facing: 'west', half, hinge: 'left', open: false, powered: false }, 0).stateId;
  for (const [dx, half, sequence] of [[2, 'lower', 42], [4, 'upper', 52]]) {
    const door = hopper.offset(dx, 0, 0);
    await serv.setBlock(w, door, doorHalf('lower'));
    await serv.setBlock(w, door.offset(0, 1, 0), doorHalf('upper'));
    await dig(half === 'lower' ? door : door.offset(0, 1, 0), sequence);
    await until('the door\'s other half gone with it', async () => (await w.getBlock(door)).type === 0 && (await w.getBlock(door.offset(0, 1, 0))).type === 0);
    assert.equal(count('oak_door'), dx / 2, `a door broken by its ${half} half: one door`);
  }
  const stone = hopper.offset(-3, 0, 0);
  await serv.setBlockType(w, stone, serv.mcData.blocksByName.stone.id);
  inv().updateSlot(hand, new Item(id('redstone_torch'), 1));
  await settle();
  bot._client.write('block_place', { hand: 0, location: stone, direction: 4, cursorX: 0, cursorY: 0.5, cursorZ: 0.5, insideBlock: false, worldBorderHit: false, sequence: 44 });
  const torch = stone.offset(-1, 0, 0);
  await until('a redstone torch put on the stone\'s side', async () => (await w.getBlock(torch)).name === 'redstone_wall_torch');
  await dig(torch, 45);
  assert.equal(count('redstone_torch'), 1, 'a redstone wall torch broken: the torch back');
  // (a piston pushed out by a redstone block beside it, its head broken by hand: the piston goes with it, dropped once —
  // PistonHeadBlock.onRemove —; in creative the piston goes without a drop — its playerWillDestroy)
  inv().updateSlot(hand, new Item(id('iron_pickaxe'), 1));
  const piston = hopper.offset(0, 0, 2);
  const pistonUp = serv.PrismarineBlock.fromProperties('piston', { facing: 'up', extended: false }, 0).stateId;
  await serv.setBlock(w, piston, pistonUp);
  await serv.setBlockType(w, piston.offset(1, 0, 0), serv.mcData.blocksByName.redstone_block.id);
  await until('the piston pushed out', async () => (await w.getBlock(piston.offset(0, 1, 0))).name === 'piston_head', 3000);
  await dig(piston.offset(0, 1, 0), 46);
  await until('the piston gone with its head', async () => (await w.getBlock(piston)).type === 0);
  await settle();
  assert.deepEqual([count('piston'), count('piston_head')], [1, 0], 'a piston\'s head broken: the piston, once');
  for (const e of Object.values(serv.entities)) if (e.name === 'item') e.destroy();
  for (let i = 0; i < inv().slots.length; i++) if (inv().slots[i] && inv().slots[i].name === 'piston') inv().updateSlot(i, null);
  player.setGameMode(1);
  await settle();
  await serv.setBlock(w, piston, pistonUp);
  await until('the piston pushed out again', async () => (await w.getBlock(piston.offset(0, 1, 0))).name === 'piston_head', 3000);
  bot._client.write('block_dig', { status: 0, location: piston.offset(0, 1, 0), face: 1, sequence: 48 });
  await until('the piston gone with its head in creative', async () => (await w.getBlock(piston)).type === 0 && (await w.getBlock(piston.offset(0, 1, 0))).type === 0);
  await settle();
  assert.equal(count('piston'), 0, 'in creative: no piston dropped');
  player.setGameMode(0);
  await serv.setBlockType(w, piston.offset(1, 0, 0), 0);
  await settle();
  for (const e of Object.values(serv.entities)) if (e.name === 'item') e.destroy();
  for (let i = 0; i < inv().slots.length; i++) if (inv().slots[i]) inv().updateSlot(i, null);

  // ---- breath: eyes under water lose air (the client's bubbles), out of the water it comes back
  const head = player.position.floored().offset(0, 1, 0);
  await serv.setBlockType(w, head, serv.mcData.blocksByName.water.id);
  await until('air lost with the eyes under water', () => player.air < 285 && bot.oxygenLevel < 20, 3000);
  await serv.setBlockType(w, head, 0);
  await until('air back out of the water', () => player.air === 300, 3000);

  // ---- death: the game's message, the inventory on the ground, the experience as orbs; a respawn starts afresh
  inv().updateSlot(36, new Item(id('diamond'), 5));
  inv().updateSlot(10, new Item(id('dirt'), 32));
  player.setXp(160);
  await settle();
  const died = new Promise((resolve) => bot._client.once('death_combat_event', resolve));
  await command('kill');
  const message = nbt.simplify((await within(died, "the death message")).message);
  assert.equal(message.translate, 'death.attack.genericKill', 'the death screen\'s message');
  assert.ok(lastSaid('death.attack.genericKill'), 'and in the chat');
  assert.ok(inv().slots.every((s) => !s), 'nothing kept');
  assert.deepEqual([thrown('diamond')[0]?.item.count, thrown('dirt')[0]?.item.count], [5, 32], 'the inventory on the ground');
  const orbs = Object.values(serv.entities).filter((e) => e.name === 'experience_orb');
  assert.equal(orbs.reduce((a, o) => a + o.xpValue, 0), Math.min(player.level * 7, 100), 'experience left as orbs (7 a level, 100 at most)');
  for (const e of Object.values(serv.entities)) if (e.name === 'item' || e.name === 'experience_orb') e.destroy();
  player.food = 3;
  const levelEvents = bot.levelChunksLoadStarts;
  respawn();
  await until('respawned', () => player.health === 20 && !player.dead);
  await until('the respawn says the level\'s chunks come (game event 13)', () => bot.levelChunksLoadStarts === levelEvents + 1);
  assert.deepEqual([player.food, player.xp], [20, 0], 'a respawn: full food, no experience');

  // ---- keep_inventory, typed rules
  await command('gamerule keep_inventory true');
  assert.deepEqual(lastSaid('commands.gamerule.set')?.with?.map((a) => a.text ?? a), ['keep_inventory', 'true'], '/gamerule answers with the 26.x id');
  await command('gamerule keepInventory 7');
  assert.ok(lastSaid('parsing.bool.invalid'), 'a rule\'s value is typed');
  await command('gamerule random_tick_speed 5');
  assert.equal(serv.gameRule('randomTickSpeed'), 5, 'a whole number rule (its old name too)');
  inv().updateSlot(36, new Item(id('emerald'), 3));
  await settle();
  await command('kill');
  await until('dead', () => player.dead);
  assert.equal(inv().slots[36]?.count, 3, 'keep_inventory: the inventory is kept');
  // (the action by name, as a serialized packet — a LAN guest's — has it)
  bot._client.write('client_command', { actionId: 'perform_respawn' });
  await until('respawned (a LAN guest\'s request)', () => !player.dead);

  // ---- rain, the day count
  await command('weather rain');
  assert.ok(lastSaid('commands.weather.set.rain'));
  await until('rain on the client (/weather rain starts rain)', () => bot.isRaining, 3000);
  await command('time set 1000');
  await command('time add 1d');
  assert.equal(Math.floor(serv.time / 1000), 25, 'the day time does not wrap');
  await until('the moon of the next day', () => bot.time.day === 1 && bot.time.moonPhase === 1, 3000);

  // ---- saved, loaded again: the rules typed, the day stopped then going on again (doDaylightCycle was read backwards,
  // then a second copy of it kept the day still once the rule was set again), food kept
  await command('gamerule advance_time false');
  player.food = 13;
  // (the game's save, as the client's: it waits for a background write of the players, which puts back the level it read)
  await serv.saveEverything();
  await stop();
  await sleep(300);
  ({ serv, bot, player, stop } = await start(world, { difficulty: 0 }));
  await settle();
  assert.equal(serv.difficulty, 2, 'the world\'s difficulty, saved');
  assert.deepEqual([serv.gameRule('keep_inventory'), serv.gameRule('random_tick_speed'), serv.gameRule('advance_time')], [true, 5, false], 'the rules, typed');
  assert.ok(serv.time >= 25000 && serv.weather.raining, 'the day count and the rain, saved');
  const t = serv.time;
  await command('gamerule advance_time true');
  await until('the day goes on once the rule is set again', () => serv.time > t, 2500);
  assert.equal(player.food, 13, 'the food level, saved');
  await stop();
}

/** A world as Create World makes it: its mode, commands and difficulty in level.dat, read back over the client's defaults; its bonus chest. */
async function worldSettings() {
  const world = path.join(scratch, 'settings');
  let { serv, bot, player, stop } = await start(world, { gameMode: 1, difficulty: 1, 'everybody-op': false, bonusChest: true });
  assert.equal(player.op, false, 'a world made without commands: no operator');
  // (the game's bonus chest: in the spawn chunk, its loot table, a torch on each side of it on flat ground)
  const spawn = await serv.getSpawnPoint(serv.overworld), { Vec3 } = req('vec3');
  const cx = Math.floor(spawn.x / 16), cz = Math.floor(spawn.z / 16);
  let chest;
  await until('the bonus chest', async () => {
    const column = await serv.overworld.getColumn(cx, cz);
    for (let i = 0; i < 16 * 16 * 16 && !chest; i++) if (column.getBlock(new Vec3(i & 15, i >> 8, (i >> 4) & 15)).name === 'chest') chest = new Vec3(cx * 16 + (i & 15), i >> 8, cz * 16 + ((i >> 4) & 15));
    return chest;
  });
  await until('its torches', async () => (await Promise.all([[0, -1], [0, 1], [-1, 0], [1, 0]].map(([x, z]) => serv.overworld.getBlock(chest.offset(x, 0, z))))).every((b) => b.name === 'torch'));
  assert.equal((await serv.containers.entityAt(serv.overworld, chest))?.LootTable?.value, 'minecraft:chests/spawn_bonus_chest');
  await serv.saveEverything();
  await stop();
  const { gunzipSync, gzipSync } = await import('node:zlib'), nbt = req('prismarine-nbt');
  const levelFile = path.join(world, 'level.dat');
  const levelRaw = () => nbt.parseUncompressed(gunzipSync(fs.readFileSync(levelFile)));
  const level = nbt.simplify(levelRaw()).Data;
  assert.deepEqual([level.GameType, level.allowCommands, level.Difficulty, level.MapFeatures], [1, 0, 1, 1], 'level.dat: the world\'s mode, commands, difficulty, structures');
  // (loaded again as the client loads a saved world: its defaults — survival, everybody-op, Peaceful — under the world's own)
  ({ serv, bot, player, stop } = await start(world));
  assert.deepEqual([serv.gameMode, player.op, serv.difficulty], [1, false, 1], 'the world\'s settings read back');
  await stop();
  // (a world saved before level.dat had its GameType, opened and saved again: still none — not the client's Survival)
  const old = levelRaw();
  delete old.value.Data.value.GameType;
  fs.writeFileSync(levelFile, gzipSync(nbt.writeUncompressed(old)));
  ({ serv, bot, player, stop } = await start(world));
  await serv.saveEverything();
  await stop();
  assert.equal(nbt.simplify(levelRaw()).Data.GameType, undefined, 'an older world\'s unknown mode is not saved as Survival');
  // (a superflat world with its own layers and the rules it was made with — Create World's Customize, Game Rules —: from
  // the world's bottom up, the village and its settings in level.dat, and new land the same once it is loaded again with
  // the client's defaults)
  const flat = { layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:sandstone', height: 3 }, { block: 'minecraft:water', height: 2 }], biome: 'minecraft:desert', features: false, lakes: false, structure_overrides: ['minecraft:villages'] };
  const flatWorld = path.join(scratch, 'flat');
  // (generated here, not in workers, from the page's own worldgen data)
  const data = { workers: 0, zipBuffers: [{ name: 'worldgen.zip', data: fs.readFileSync(path.join(tree, 'generated/mc-worldgen-data.zip')) }] };
  const column = async (x, z) => { const c = await serv.overworld.getColumn(x, z); return [-64, -63, -61, -60, -59, -58].map((y) => c.getBlock(new Vec3(3, y, 3)).name); };
  const layers = ['bedrock', 'sandstone', 'sandstone', 'water', 'water', 'air'];
  ({ serv, bot, player, stop } = await start(flatWorld, { generation: { name: 'default', options: { ...data, flat, seed: 12345 } }, gameRules: { keep_inventory: true, random_tick_speed: 7 }, bonusChest: true }));
  assert.deepEqual(await column(0, 0), layers, 'the layers asked for, from the bottom of the world');
  // (no dry ground but a village's: the game's spawn all the same, not a walk over the water)
  const flatSpawn = await serv.getSpawnPoint(serv.overworld);
  assert.ok(Math.abs(flatSpawn.x) <= 96 && Math.abs(flatSpawn.z) <= 96, `the spawn near the origin: ${flatSpawn}`);
  assert.deepEqual([serv.gameRule('keep_inventory'), serv.gameRule('random_tick_speed'), serv.gameRule('mob_griefing')], [true, 7, true], 'the rules it was made with');
  assert.equal(bot.game.levelType, 'flat', 'the client is told the world is flat (its horizon)');
  await serv.saveEverything();
  await stop();
  const saved = nbt.simplify(nbt.parseUncompressed(gunzipSync(fs.readFileSync(path.join(flatWorld, 'level.dat'))))).Data;
  assert.deepEqual([saved.generatorName, saved.generatorOptions, saved.BonusChest, saved.GameRules.keepInventory], ['flat', { ...flat, features: 0, lakes: 0 }, 1, 'true'], 'level.dat: what Re-Create reads');
  ({ serv, bot, player, stop } = await start(flatWorld, { generation: { name: 'default', options: data } }));
  assert.deepEqual(await column(40, 40), layers, 'new land of a world loaded again');
  assert.equal(serv.gameRule('keep_inventory'), true);
  await stop();
}

/** Each dig and use acknowledged once its block changes are sent, as the game's server does (the client keeps the blocks
 * it predicted, and the server's updates of them aside, until then: a missing acknowledgement hides them), and a bucket's
 * sound not sent to the player who used it (its client plays it). */
async function acknowledgements() {
  const { serv, bot, player, stop } = await start(path.join(scratch, 'acks'), { gameMode: 1 });
  const events = [];
  bot._client.on('block_change', (p) => events.push(`block_change ${p.location.x},${p.location.y},${p.location.z}`));
  // (two changes or more of one section come as one packet, as the game's server sends them: ChunkHolder.broadcastChanges)
  bot._client.on('multi_block_change', ({ chunkCoordinates: c, records }) => {
    for (const r of records) events.push(`block_change ${c.x * 16 + ((r >> 8) & 15)},${c.y * 16 + (r & 15)},${c.z * 16 + ((r >> 4) & 15)}`);
  });
  bot._client.on('acknowledge_player_digging', (p) => events.push(`ack ${p.sequenceId}`));
  bot._client.on('sound_effect', (p) => events.push(`sound ${p.sound?.data?.soundName ?? ''}`));
  /** the action `sequence` acknowledged after a block change at each of `positions` */
  const acknowledgedAfter = async (what, sequence, positions) => {
    await until(`${what}: acknowledged`, () => events.includes(`ack ${sequence}`));
    const ack = events.indexOf(`ack ${sequence}`);
    for (const p of positions) assert.ok(events.indexOf(`block_change ${p.x},${p.y},${p.z}`) < ack && events.includes(`block_change ${p.x},${p.y},${p.z}`), `${what}: the change at ${p} before the acknowledgement (${events.join(', ')})`);
  };
  await sleep(300);
  const feet = player.position.floored();
  // (a creative dig: its START only)
  const dug = feet.offset(2, -1, 0);
  events.length = 0;
  bot._client.write('block_dig', { status: 0, location: dug, face: 1, sequence: 11 });
  await acknowledgedAfter('a creative dig', 11, [dug]);
  assert.equal((await serv.overworld.getBlock(dug)).type, 0, 'a creative dig breaks the block');
  // (a door: its two halves)
  const door = feet.offset(-2, 0, 0);
  const state = (half) => serv.PrismarineBlock.fromProperties(serv.mcData.blocksByName.oak_door.id, { facing: 'west', half, hinge: 'left', open: false, powered: false }, 0).stateId;
  await serv.setBlock(serv.overworld, door, state('lower'));
  await serv.setBlock(serv.overworld, door.offset(0, 1, 0), state('upper'));
  await sleep(100);
  events.length = 0;
  bot._client.write('block_place', { location: door, direction: 4, hand: 0, cursorX: 0, cursorY: 0.5, cursorZ: 0.5, insideBlock: false, sequence: 12, worldBorderHit: false });
  await acknowledgedAfter('a door opened', 12, [door, door.offset(0, 1, 0)]);
  // (a water bucket poured at the feet, looking down)
  player.inventory.updateSlot(36 + player.heldItemSlot, new serv.PrismarineItem(serv.mcData.itemsByName.water_bucket.id, 1));
  await sleep(100);
  events.length = 0;
  bot._client.write('use_item', { hand: 0, sequence: 13, rotation: { x: 0, y: 90 } });
  await acknowledgedAfter('a bucket poured', 13, [feet]);
  assert.equal((await serv.overworld.getBlock(feet)).name, 'water', 'the water poured');
  assert.ok(!events.some((e) => /^sound .*bucket/.test(e)), `the bucket's sound is not sent to its user (${events.join(', ')})`);
  await stop();
}

async function protocolFixes() {
  fs.mkdirSync(scratch, { recursive: true });
  const { serv, bot, player, stop } = await start(path.join(scratch, 'protocol'), { difficulty: 2 });
  try {
    const Item = serv.PrismarineItem;
    const id = name => serv.mcData.itemsByName[name].id;
    // Parsed LAN requests must answer with the statistics the server keeps.
    player.awardStat('custom', 'jump', 3);
    const reply = new Promise(resolve => bot._client.once('statistics', resolve));
    bot._client.write('client_command', { actionId: 'request_stats' });
    const packet = await Promise.race([reply, sleep(2000).then(() => { throw Error('stats timed out'); })]);
    assert.ok(packet.entries.some(e => e.categoryId === 8 && e.statisticId === serv.statId('custom', 'jump') && e.value === 3));
    // Every biome registry index must match the one written in chunk palettes.
    const { registryCodecOf } = req('flying-squid/dist/lib/registryCodec');
    const entries = registryCodecOf(serv.mcData)['minecraft:worldgen/biome'].entries;
    for (const biome of serv.mcData.biomesArray) assert.equal(entries[biome.id].key, `minecraft:${biome.name}`);
    // Sneaking/sprinting and the input packet must preserve gliding for the other players.
    player.fallFlying = true;
    for (const actionId of ['start_sprinting', 'start_sneaking', 'stop_sprinting', 'stop_sneaking']) {
      bot._client.write('entity_action', { entityId: player.id, actionId, jumpBoost: 0 });
      assert.ok(player.sharedFlagsEntry().value & 0x80);
    }
    bot._client.write('player_input', { inputs: { shift: true } });
    assert.ok(player.sharedFlagsEntry().value & 0x80);
    player.fallFlying = false;
    // Metadata must survive the real LAN protocol serializer (byte is signed).
    const serializer = req('minecraft-protocol').createSerializer({ state: 'play', isServer: true, version: VERSION });
    const parser = req('minecraft-protocol').createDeserializer({ state: 'play', isServer: false, version: VERSION });
    player.fallFlying = true; player.sprinting = true;
    const encoded = serializer.createPacketBuffer({ name: 'entity_metadata', params: { entityId: player.id, metadata: [player.sharedFlagsEntry()] } });
    assert.ok(parser.parsePacketBuffer(encoded).data.params.metadata[0].value & 0x80);
    // A held rocket in flight spawns an attached entity and consumes exactly one.
    const slot = 36 + player.heldItemSlot;
    player.inventory.updateSlot(6, new Item(id('elytra'), 1));
    player.onGround = false;
    player.inventory.updateSlot(slot, new Item(id('firework_rocket'), 2));
    bot._client.write('use_item', { hand: 0, sequence: 91, rotation: { x: 0, y: 0 } });
    await until('attached rocket', () => Object.values(serv.entities).find(e => e.name === 'firework_rocket'));
    const rocket = Object.values(serv.entities).find(e => e.name === 'firework_rocket');
    assert.equal(rocket.attachedTo, player);
    assert.equal(player.inventory.slots[slot].count, 1);
    serializer.createPacketBuffer({ name: 'entity_metadata', params: { entityId: rocket.id, metadata: rocket.metadata } });
    player.fallFlying = false;
    // A creative sword cannot destroy a block; an empty hand can.
    player.gameMode = 1;
    const stone = player.position.floored().offset(1, 0, 0);
    await serv.setBlockType(player.world, stone, serv.mcData.blocksByName.stone.id);
    player.inventory.updateSlot(slot, new Item(id('diamond_sword'), 1));
    bot._client.write('block_dig', { status: 0, location: stone, face: 1, sequence: 92 });
    await sleep(100);
    assert.equal((await player.world.getBlock(stone)).name, 'stone');
    player.inventory.updateSlot(slot, null);
    bot._client.write('block_dig', { status: 0, location: stone, face: 1, sequence: 93 });
    await sleep(100);
    assert.equal((await player.world.getBlock(stone)).name, 'air');
    player.gameMode = 0;
    // Player chat uses its own packet and survives the serialized LAN transport.
    const chatReply = new Promise(resolve => bot._client.once('player_chat', resolve));
    serv.sendPlayerChat(player, 'Bonjour');
    const chat = await chatReply;
    assert.equal(chat.plainMessage, 'Bonjour');
    assert.equal(chat.senderUuid, player.uuid);
    serializer.createPacketBuffer({ name: 'player_chat', params: chat });
    // Permission status follows the operator flag (host 4, LAN guest 2, non-op 0).
    assert.equal(player.permissionLevel(), 4);
    const statuses = [];
    bot._client.on('entity_status', p => statuses.push(p.entityStatus));
    player.op = false; player.opLevel = 2; player.op = true;
    await sleep(100); assert.ok(statuses.includes(24) && statuses.includes(26), JSON.stringify(statuses));
    // Renaming computes a result and a level cost from the name_item packet.
    const anvil = player.position.floored().offset(2, 0, 0);
    await serv.setBlockType(player.world, anvil, serv.mcData.blocksByName.anvil.id);
    player.openAnvil(anvil);
    player.customWindow.updateSlot(0, new Item(id('diamond_sword'), 1));
    bot._client.write('name_item', { name: 'Épée de test' });
    await sleep(100);
    assert.ok(player.customWindow.slots[2], 'anvil produced a named result');
    assert.equal(player.customWindow.slots[2].componentMap.get('custom_name').data.value.text.value, 'Épée de test');
    bot._client.write('close_window', { windowId: player.windowId });
    // Ten server ticks, regardless of wall time, end the damage immunity interval.
    player.health = 20; player.foodSaturation = 0;
    const hurtAt = serv.tickCount;
    assert.ok(serv.hurt(player, 2, { knockback: 0 }));
    assert.equal(player.health, 18);
    assert.equal(serv.hurt(player, 2, { knockback: 0 }), false);
    serv.tickCount = hurtAt + 10;
    assert.ok(serv.hurt(player, 2, { knockback: 0 }));
    assert.equal(player.health, 16);
    // Ground items merge without losing their total or crossing world boundaries.
    const itemEntity = serv.mcData.entitiesByName.item.id;
    const pos = player.position.offset(8, 0, 0);
    serv.spawnObject(itemEntity, player.world, pos, { item: new Item(id('coal'), 7), pickupTime: 60000, deathTime: 60000 });
    serv.spawnObject(itemEntity, player.world, pos.clone(), { item: new Item(id('coal'), 5), pickupTime: 60000, deathTime: 60000 });
    await until('two coal stacks merged', () => Object.values(serv.entities).filter(e => e.name === 'item' && e.item?.name === 'coal').length === 1, 4000);
    assert.equal(Object.values(serv.entities).find(e => e.name === 'item' && e.item?.name === 'coal').item.count, 12);
  } finally { await stop(); }
}

// (the process ends with the check: an unsettled wait would otherwise end it silently with status 0)
const keepAlive = setInterval(() => {}, 1000);
const run = args.includes('--vanilla')
  ? () => recordJukebox(harness, scratch, args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 26301)
  : () => main().then(() => jukeboxCheck(harness, scratch));
run().then(() => {
  fs.rmSync(scratch, { recursive: true, force: true });
  process.stderr.write(args.includes('--vanilla') ? 'squid-check: recorded\n' : 'squid-check: all passed\n');
  clearInterval(keepAlive);
  process.exit(0);
}, (err) => {
  process.stderr.write(`squid-check FAILED: ${err?.stack ?? err}\n(world kept in ${scratch})\n`);
  process.exit(1);
});
