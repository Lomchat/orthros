// Real browser traversal of the Orthros title screen and a loopback vanilla server.
// Run with tools/with-browser-slot.sh navig timeout 180 node tools/minecraft/check-native.mjs STAGE_DIR.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import { rconClient } from '../../src/server/ports/minecraft-worlds.js';
import { serverStatus } from '../../src/server/ports/minecraft.js';

const dir = await fs.realpath(process.argv[2] ?? '.');
assert.ok(dir.startsWith('/tmp/orthros-scratch/'), 'Use the scratch directory created by check-native-stage.mjs');
const stage = JSON.parse(await fs.readFile(path.join(dir, 'stage.json'), 'utf8'));
const { gamePort, httpPort, rconPort, password, version, terrain, manifestName, serverVersion = version } = stage;
assert.ok(httpPort && ['26.3', '26.4'].includes(version), 'The check needs an Orthros stage');
const base = `http://127.0.0.1:${httpPort}`;
const player = 'Native' + crypto.randomBytes(3).toString('hex');
const newContent = version === '26.4' && serverVersion === version;
const buildingBlock = newContent ? 'polished_calcite_bricks' : 'cobblestone';
const log = (event, data) => console.log(event, JSON.stringify(data));
const wait = async (label, check, ms = 10000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(120);
  }
  throw new Error(`Timed out: ${label}`);
};

const status = await serverStatus(gamePort);
assert.ok(status.online && status.version === serverVersion, `Expected ${serverVersion}, got ${JSON.stringify(status)}`);
const consoleLog = createWriteStream(path.join(dir, 'browser.log'));
const logDone = finished(consoleLog);
let browser, rcon;
const pageErrors = [], decoderErrors = [], external = new Set();
try {
  rcon = await rconClient({ port: rconPort, password, timeout: 3500 });
  const getPosition = async () => {
    const answer = await rcon.command(`data get entity ${player} Pos`);
    const pos = answer.match(/\[([-\d.eE+]+)d?, ([-\d.eE+]+)d?, ([-\d.eE+]+)d?\]/);
    assert.ok(pos, answer);
    return pos.slice(1).map(Number);
  };
  const checkBlock = async (pos, block) => {
    const answer = await rcon.command(`execute if block ${pos.join(' ')} minecraft:${block}`);
    assert.match(answer, /Test passed/, `Expected ${block} at ${pos}: ${answer}`);
  };
  const waitStack = async (nbtPath, count, item = buildingBlock) => wait('Java ' + nbtPath, async () => {
    const answer = await rcon.command(`data get entity ${player} ${nbtPath}`);
    return answer.includes(`id: "minecraft:${item}"`) && new RegExp(`count: ${count}\\b`).test(answer) && answer;
  });
  const online = () => rcon.command('list').then(answer => answer.includes(player));

  browser = await chromium.launch({ channel: 'chromium', headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR', reducedMotion: 'reduce' });
  page.on('pageerror', error => {
    pageErrors.push(error.message);
    consoleLog.write(`pageerror ${error.stack ?? error.message}\n`);
  });
  page.on('console', message => {
    const line = message.text();
    consoleLog.write(`${message.type()} ${line.slice(0, 4000)}\n`);
    if (/packet dropped|Parse error for|Serialization error for|Chunk parsing error|PartialReadError|Error decoding packet|Could not deserialize/i.test(line)) {
      decoderErrors.push(line);
    }
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== base) external.add(url.origin);
  });
  page.on('websocket', socket => {
    const url = new URL(socket.url());
    if (url.origin.replace(/^ws/, 'http') !== base) external.add(url.origin);
  });
  page.on('response', response => {
    if (response.status() >= 400) consoleLog.write(`http ${response.status()} ${new URL(response.url()).pathname}\n`);
  });
  await page.goto(`${base}/ports/minecraft/${manifestName}/`);
  await page.locator('#mcName').fill(player);
  await page.locator('#mcVersion').selectOption(version);
  await page.locator('#play').click();
  const frame = page.frameLocator('#game');
  const multiplayer = frame.locator('[data-test-id="servers-screen-button"]');
  await multiplayer.click({ timeout: 60000 });
  const client = await wait('client frame', () => page.frames().find(frame => /\/app\/.+\/index\.html/.test(frame.url())));
  await client.waitForFunction(() => !!window.options);
  await client.evaluate(() => { window.options.renderDistance = 4; });
  const spawn = async () => {
    await frame.locator('.server-row').first().click({ timeout: 12000 });
    await frame.getByText(/^(Join|Join Server|Rejoindre)$/).last().click({ timeout: 12000 });
    await client.waitForFunction(() => !!window.miscUiState?.gameLoaded && !!window.bot?.entity?.position &&
      Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length >= 5, null, { timeout: 60000 });
    const state = await client.evaluate(() => {
      const { bot } = window, p = bot.entity.position;
      return { version: bot.version, position: [p.x, p.y, p.z],
        columns: Object.keys(window.appViewer.rendererState.world.chunksLoaded).length };
    });
    assert.equal(state.version, version);
    const pos = await getPosition();
    assert.ok(Math.hypot(...pos.map((value, i) => value - state.position[i])) < 2, `Java ${pos} differs from browser ${state.position}`);
    log('SPAWN', { ...state, java: pos });
    return pos;
  };
  const p = await spawn();
  if (terrain === 'normal') {
    // Test blocks from multiple naturally generated sections before setting up the arena.
    const layers = await client.evaluate(() => {
      const { bot } = window;
      const p = bot.entity.position.floored();
      return [-56, -32, 0, 32, 48].map(y => {
        const q = p.offset(0, y - p.y, 0);
        return { pos: [q.x, q.y, q.z], block: bot.blockAt(q)?.name };
      }).filter(({ block }) => block && !['air', 'cave_air', 'void_air'].includes(block));
    });
    assert.ok(layers.length >= 3, 'Expected terrain blocks from at least three sections');
    for (const { pos, block } of layers) await checkBlock(pos, block);
    log('LAYERS', layers);

    const sampleBiomes = (pos) => client.evaluate(([x, y, z]) => {
      const { bot } = window;
      const V = bot.entity.position.constructor;
      return [-24, -12, 0, 12, 24].flatMap(dx => [-24, -12, 0, 12, 24].map(dz => {
        const q = new V(x + dx, y, z + dz);
        if (!bot.world.getColumnAt(q)) return;
        const biome = bot.registry.biomes[bot.world.getBiome(q)];
        if (biome) return { pos: [q.x, q.y, q.z], biome: biome.name.replace(/^minecraft:/, '') };
      })).filter(Boolean);
    }, pos.map(Math.floor));
    const samples = await sampleBiomes(p);
    const answer = await rcon.command(`execute at ${player} run locate biome minecraft:desert`);
    const loc = answer.match(/\[(-?\d+), [^,]+, (-?\d+)\]/);
    assert.ok(loc, answer);
    await rcon.command(`gamemode spectator ${player}`);
    await rcon.command(`tp ${player} ${loc[1]} 74 ${loc[2]}`);
    await client.waitForFunction(([x, z]) => {
      const p = window.bot?.entity?.position;
      return p && Math.abs(p.x - x) < 2 && Math.abs(p.z - z) < 2 &&
        Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length >= 5 && !!window.bot.blockAt(p);
    }, loc.slice(1).map(Number), { timeout: 40000 });
    samples.push(...await sampleBiomes([Number(loc[1]), 74, Number(loc[2])]));
    const verified = new Set();
    for (const { pos, biome } of samples) {
      if (verified.has(biome)) continue;
      // 26.3 chooses its biome within the neighborhood using a seed we do not use in this smoke check.
      const answer = await rcon.command(`execute positioned ${pos.join(' ')} if biome ~ ~ ~ minecraft:${biome}`);
      if (answer.includes('Test passed')) verified.add(biome);
    }
    const observed = new Set(samples.map(sample => sample.biome));
    assert.ok(observed.size >= 2 && verified.has('desert') && (version !== '26.4' || verified.size >= 2),
      `Expected multiple biomes and a named Java desert. Browser: ${[...observed]}, Java verified: ${[...verified]}`);
    log('BIOMES', [...verified]);
  }

  const x = Math.floor(p[0]), y = Math.max(90, Math.min(300, Math.floor(p[1]) + 8)), z = Math.floor(p[2]);
  await rcon.command(`forceload add ${x - 3} ${z - 3} ${x + 3} ${z + 7}`);
  const fill = (y1, y2, block) => rcon.command(`fill ${x - 3} ${y1} ${z - 3} ${x + 3} ${y2} ${z + 7} minecraft:${block}`);
  await wait('arena chunks', async () => /Successfully|No blocks were filled/i.test(await fill(y, y, 'stone')));
  await fill(y + 1, y + 3, 'air');
  const start = [x + 0.5, y + 1, z + 0.5];
  await rcon.command(`tp ${player} ${start.join(' ')} 0 0`);
  await rcon.command(`gamemode survival ${player}`);
  await client.waitForFunction(([x, y, z]) => {
    const b = window.bot, p = b?.entity?.position;
    return p && Math.hypot(p.x - x, p.y - y, p.z - z) < 0.1 && b.blockAt(p.offset(0, -1, 0))?.name === 'stone';
  }, start);
  await client.evaluate(async () => {
    const b = window.bot, p = b.entity.position;
    await b.lookAt(p.offset(0, 1.62, 8), true);
    b.setControlState('forward', true);
  });
  try { await wait('Java movement', async () => (await getPosition())[2] > start[2] + 1.2, 6000); }
  finally { await client.evaluate(() => window.bot.setControlState('forward', false)); }
  const walked = await getPosition();
  assert.ok(walked[2] > start[2] + 1.2 && walked[2] < start[2] + 4, `Unexpected movement ${walked}`);
  log('MOVE', { from: start, java: walked });

  // Give block interactions a repeatable camera origin after the player's movement has been verified.
  const actionPos = [x + 0.5, y + 1, z + 2.5];
  await rcon.command(`tp ${player} ${actionPos.join(' ')} 0 0`);
  await client.waitForFunction(([x, y, z]) => {
    const p = window.bot.entity.position;
    return Math.hypot(p.x - x, p.y - y, p.z - z) < 0.1;
  }, actionPos);
  await rcon.command(`clear ${player}`);
  await rcon.command(`item replace entity ${player} hotbar.0 with minecraft:${buildingBlock} 3`);
  await client.waitForFunction(block => window.bot.inventory.slots[36]?.name === block && window.bot.inventory.slots[36].count === 3, buildingBlock);
  const floor = [x, y, z + 4], placed = [x, y + 1, z + 4], dug = [x + 2, y + 1, z + 2];
  await rcon.command(`setblock ${dug.join(' ')} minecraft:dirt`);
  await client.waitForFunction(([x, y, z]) => {
    const b = window.bot, V = b.entity.position.constructor;
    return b.blockAt(new V(x, y, z))?.name === 'dirt';
  }, dug);
  const interact = (kind, pos, yOffset, duration) => client.evaluate(async ({ kind, pos, yOffset, duration }) => {
    const b = window.bot, V = b.entity.position.constructor;
    b.setQuickBarSlot(0);
    await b.lookAt(new V(pos[0] + 0.5, pos[1] + yOffset, pos[2] + 0.5), true);
    await new Promise(resolve => setTimeout(resolve, 180));
    const target = b.mouse.getCursorState().cursorBlock;
    if (!target?.position.equals(new V(...pos))) throw new Error(`Expected cursor at ${pos}, got ${target?.position}`);
    if (kind === 'right') return b.rightClick();
    b.leftClickStart();
    try { await new Promise(resolve => setTimeout(resolve, duration)); }
    finally { b.leftClickEnd(); }
  }, { kind, pos, yOffset, duration });
  await interact('right', floor, 1, 0);
  await client.waitForFunction(({ pos: [x, y, z], block }) => {
    const b = window.bot, V = b.entity.position.constructor;
    return b.blockAt(new V(x, y, z))?.name === block && b.inventory.slots[36]?.count === 2;
  }, { pos: placed, block: buildingBlock });
  await checkBlock(placed, buildingBlock);
  await interact('left', dug, 0.55, 1400);
  await client.waitForFunction(([x, y, z]) => {
    const b = window.bot, V = b.entity.position.constructor;
    return b.blockAt(new V(x, y, z))?.name === 'air';
  }, dug);
  await checkBlock(dug, 'air');
  log('BLOCKS', { block: buildingBlock, placed, dug });

  await client.locator('body').press('e');
  const inventory = frame.locator('.mc-inv-overlay-window > .mc-inv-root');
  await inventory.locator('[data-slot="36"]').click({ timeout: 10000 });
  await inventory.locator('[data-slot="9"]').click({ timeout: 10000 });
  await client.waitForFunction(block => window.bot.inventory.slots[9]?.name === block && window.bot.inventory.slots[9].count === 2, buildingBlock);
  log('INVENTORY', await waitStack('Inventory[{Slot:9b}]', 2));
  await page.screenshot({ path: path.join(dir, 'native.png') });
  await client.locator('body').press('e');
  await inventory.waitFor({ state: 'hidden' });
  if (newContent) {
    await rcon.command(`item replace entity ${player} hotbar.0 with minecraft:ice_ball 2`);
    await client.waitForFunction(() => window.bot.inventory.slots[36]?.name === 'ice_ball');
    await client.locator('body').press('f');
    await client.waitForFunction(() => window.bot.inventory.slots[45]?.name === 'ice_ball');
    log('OFFHAND', await waitStack('equipment.offhand', 2, 'ice_ball'));
  }

  await client.evaluate(() => window.showModal({ reactType: 'pause-screen' }));
  await frame.getByText(/^(Disconnect|Déconnexion|Se déconnecter)$/).click({ timeout: 15000 });
  await wait('player disconnected', async () => !await online());
  await multiplayer.or(frame.locator('.server-row').first()).waitFor({ timeout: 12000 });
  if (await multiplayer.isVisible()) await multiplayer.click();
  await spawn();
  await checkBlock(placed, buildingBlock);
  await checkBlock(dug, 'air');
  log('REJOIN', await waitStack('Inventory[{Slot:9b}]', 2));
  if (newContent) await waitStack('equipment.offhand', 2, 'ice_ball');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(decoderErrors, []);
  assert.deepEqual([...external], []);
  log('RESULT', { ok: true, version, server: serverVersion, terrain, player });
} finally {
  await browser?.close();
  rcon?.close();
  consoleLog.end();
  await logDone;
}
