// Browser check of a Minecraft port's Create New World (docs/browser-ports.md, "The world screens"): the game's
// customisations, chosen on its own screens (French), reach the world — a private one on Mojang's server for a signed-in
// account (--account <name>, its password in ORTHROS_CHECK_PASSWORD; no private world yet), then one of this browser's
// for a visitor (without --account, that one alone). Superflat: Customize, its layers, Presets, "Désert"; Game Rules:
// keep_inventory on, by the keyboard; Experiments (a private world only): the villagers' trades; Bonus Chest. In the
// world: the preset's layers from the world's bottom (y -64) up, the rule and the experiment as the server has them, its
// simulation distance the option's and changed with it, the world's icon taken. Back in the list: the icon and
// "Expérimental", Re-Create with all of it — a private world's experiments asked about once more —, Single Biome's list
// searched. Evidence (screenshots) under /tmp/orthros-scratch/minecraft-check-create-<manifest>/.
//   ORTHROS_CHECK_PASSWORD=… tools/with-browser-slot.sh node tools/minecraft/check-create-world.mjs <manifest>
//     [--account <name>] [--url http://127.0.0.1:8080] [--deadline 300]
import fs from 'node:fs';
import { chromium } from 'playwright';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [name] = args, user = arg('--account'), password = process.env.ORTHROS_CHECK_PASSWORD ?? '';
if (!name || name.startsWith('--') || (user && !password)) { console.error('usage: [ORTHROS_CHECK_PASSWORD=…] check-create-world.mjs <manifest> [--account <name>] [--url u]'); process.exit(2); }
const base = arg('--url') ?? 'http://127.0.0.1:8080', root = `/tmp/orthros-scratch/minecraft-check-create-${name}`;
fs.mkdirSync(root, { recursive: true }); process.env.TMPDIR = root;
const deadline = setTimeout(() => { console.log('RESULT fail: deadline'); process.exit(1); }, Number(arg('--deadline') ?? 300) * 1000);
const t0 = Date.now(), log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${m}`);
const results = [], external = new Set(), errors = [];
const check = (what, ok, detail = '') => { results.push(!!ok); log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok && !detail ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); };
// (the preset "Désert": 1 bedrock, 3 stone, 52 sandstone, 8 sand, from y -64)
const DESERT = { '-64': 'bedrock', '-63': 'stone', '-61': 'stone', '-60': 'sandstone', '-9': 'sandstone', '-8': 'sand', '-1': 'sand' };

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
let cleanup = async () => {};
/** The page opened by a player of that name, its client's frame. */
async function open(context, player) {
  const page = await context.newPage();
  page.on('request', (r) => { const u = new URL(r.url()); if (['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) && u.origin !== base && !u.origin.startsWith(base.replace(/^http/, 'ws'))) external.add(u.origin); });
  page.on('pageerror', (e) => errors.push(e.message));
  const listed = (await (await context.request.get(`${base}/api/manifests`)).json()).find((m) => m.name === name);
  await page.goto(`${base}${listed.launchUrl}`);
  await page.fill('#mcName', player); await page.click('#play');
  for (let i = 0; i < 120; i++) { const f = page.frames().find((x) => /\/app\/(.+\/)?index\.html/.test(x.url())); if (f) return { page, frame: f }; await page.waitForTimeout(500); }
  throw new Error('no client frame');
}
const button = (frame, text) => frame.getByRole('button', { name: text, exact: typeof text === 'string' }).last();

/** Create New World filled in on its screens: a superflat world of the preset "Désert", its rule, its experiment. */
async function customize(page, frame, kind, title) {
  const shot = (what) => page.screenshot({ path: `${root}/${kind}-${what}.png` });
  await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  const field = frame.locator('input[aria-label="Nom du monde"]');
  await field.waitFor({ timeout: 30000 });
  await field.fill(title);
  for (let i = 0; i < 2; i++) await frame.getByText(/^Mode de jeu/).click(); // (creative: commands allowed)
  await frame.getByRole('tab', { name: 'Monde' }).click();
  check(`${kind}: Customize inactive for the default type`, await button(frame, 'Personnaliser').getAttribute('aria-disabled') === 'true' || await button(frame, 'Personnaliser').isDisabled());
  await frame.getByText(/^Type :/).click();
  await shot('world-tab');
  await button(frame, 'Personnaliser').click();
  await frame.getByText('Personnalisation du monde plat').waitFor({ timeout: 20000 });
  await frame.getByRole('option').nth(1).click();
  await page.waitForTimeout(1500); await shot('layers');
  const before = await frame.getByRole('option').count();
  await button(frame, 'Retirer la couche').click();
  check(`${kind}: Remove Layer takes the selected layer`, before === 3 && await frame.getByRole('option').count() === 2, `${before} layers, then ${await frame.getByRole('option').count()}`);
  await button(frame, 'Préréglages').click();
  await frame.getByRole('option', { name: 'Désert' }).click();
  await page.waitForTimeout(1500); await shot('presets');
  const code = await frame.locator('input.mcop-edit').inputValue();
  check(`${kind}: the preset's code`, code === 'minecraft:bedrock,3*minecraft:stone,52*minecraft:sandstone,8*minecraft:sand;minecraft:desert', code);
  await button(frame, 'Utiliser').click();
  await frame.getByText('Surface - 8').waitFor({ timeout: 5000 });
  await button(frame, 'Terminé').click();
  await frame.getByRole('tab', { name: 'Plus' }).click();
  await shot('more-tab');
  await button(frame, 'Règles de jeu').click();
  const search = frame.locator('input.mcop-edit').first(), rule = frame.locator('.mcop-list').getByRole('button').first();
  await search.fill('conservation');
  await frame.getByText('Conservation de l\'inventaire', { exact: false }).first().waitFor({ timeout: 10000 });
  // (by the keyboard: Enter on the rule's button changes it, the screen's own Enter — Done — leaves it alone; on Cancel,
  // reached by Shift+Tab from the search box, it drops the change)
  const press = async (...keys) => { for (const key of keys) { await page.keyboard.press(key); await page.waitForTimeout(150); } };
  await press('Tab', 'Enter');
  const changed = await search.isVisible() && await rule.innerText();
  await press('Shift+Tab', 'Shift+Tab', 'Enter');
  const left = !await search.isVisible();
  if (left) await button(frame, 'Règles de jeu').click();
  await search.fill('conservation');
  check(`${kind}: Game Rules by the keyboard: Enter changes a rule, Enter on Cancel drops it`, changed === 'Oui' && left && await rule.innerText() === 'Non', { changed, left, then: await rule.innerText() });
  await press('Tab', 'Enter');
  await shot('rules');
  await button(frame, 'Terminé').click();
  if (kind === 'private') {
    await button(frame, 'Expérimentations').click();
    await frame.getByText('Rééquilibrage du commerce').waitFor({ timeout: 10000 });
    await frame.locator('.mcop-screen').getByRole('button', { name: 'Non' }).last().click();
    await shot('experiments');
    await button(frame, 'Terminé').click();
  }
  await frame.getByRole('tab', { name: 'Monde' }).click();
  await frame.getByText('Coffre bonus').locator('xpath=..').getByRole('button').click();
  await frame.getByRole('button', { name: 'Créer un nouveau monde' }).click();
}

/** In the world: its blocks as the preset has them, read by the client — each layer's most common one around the player: this
 * preset has the biome's features, so an ore may be under its feet (a private world's seed is drawn each time). */
async function inWorld(page, frame, kind) {
  await frame.waitForFunction(() => !!window.bot?.entity?.position && window.bot.game?.gameMode, null, { timeout: 180000 });
  await frame.waitForFunction(() => { const p = window.bot.entity.position.floored(); return !!window.bot.blockAt(p.offset(0, -64 - p.y, 0)); }, null, { timeout: 60000 });
  const seen = await frame.evaluate((ys) => { const b = window.bot, p = b.entity.position.floored(); return { y: p.y, flat: b.game.levelType, blocks: Object.fromEntries(ys.map((y) => {
    const seen = {}; for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) { const n = b.blockAt(p.offset(x, Number(y) - p.y, z))?.name; if (n) seen[n] = (seen[n] ?? 0) + 1; }
    return [y, Object.entries(seen).sort((one, other) => other[1] - one[1])[0]?.[0]]; // (a column not come yet counts for nothing)
  })) }; }, Object.keys(DESERT));
  check(`${kind}: the preset's layers from the bottom of the world`, JSON.stringify(seen.blocks) === JSON.stringify(DESERT), seen);
  check(`${kind}: the client is told the world is flat`, seen.flat === 'flat', seen.flat);
  await frame.waitForFunction(() => Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length > 4 && !window.activeModalStack.length, null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(4000);
  await page.screenshot({ path: `${root}/${kind}-world.png` });
}
async function saveAndQuit(page, frame) {
  const quit = frame.getByText('Sauvegarder et quitter la partie');
  for (let i = 0; i < 5 && !await quit.isVisible(); i++) {
    await frame.evaluate(() => { if (window.activeModalStack.at(-1)?.reactType !== 'pause-screen') window.showModal({ reactType: 'pause-screen' }); });
    await quit.waitFor({ timeout: 3000 }).catch(() => {});
  }
  // (a page at 1 frame a second, its world full of animals under SwiftShader: the click waits for its frames, a minute or more)
  await quit.click({ timeout: 120000 });
  await frame.locator('[data-test-id="singleplayer-button"]').waitFor({ timeout: 60000 });
}
/** Re-Create of the world listed: the screens with what it was made with. */
async function recreate(page, frame, kind, title) {
  await frame.locator('[data-test-id="singleplayer-button"]').click();
  const row = frame.locator('div[tabindex="0"]', { hasText: title }).first();
  await row.click({ timeout: 30000 });
  const icon = await row.locator('img').first().getAttribute('src');
  await page.waitForTimeout(1000); await page.screenshot({ path: `${root}/${kind}-list.png` });
  check(`${kind}: the world's icon in the list`, kind === 'private' ? /\/icon\?v=\d+$/.test(icon) : icon.startsWith('data:image/png'), icon.slice(0, 80));
  if (kind === 'private') check('private: "Expérimental" in its line', (await row.innerText()).includes('Expérimental'), (await row.innerText()).split('\n').at(-1));
  await button(frame, 'Recréer').click();
  await frame.getByRole('tab', { name: 'Monde' }).click();
  const bonus = await frame.getByText('Coffre bonus').locator('xpath=..').getByRole('button').innerText();
  await button(frame, 'Personnaliser').click();
  const layers = await frame.getByRole('option').allInnerTexts();
  await button(frame, 'Annuler').click();
  await frame.getByRole('tab', { name: 'Plus' }).click();
  await button(frame, 'Règles de jeu').click();
  await frame.locator('input.mcop-edit').first().fill('conservation');
  const rule = await frame.locator('.mcop-list').getByRole('button').first().innerText();
  await frame.page().keyboard.press('Escape');
  check(`${kind}: Re-Create has its layers, rule and bonus chest`, layers.length === 4 && /Sable/.test(layers[0]) && /8/.test(layers[0]) && rule === 'Oui' && bonus === 'Oui', { layers, rule, bonus });
  // (Single Biome's editor, beside it)
  await frame.getByRole('tab', { name: 'Monde' }).click();
  for (let i = 0; i < 3; i++) await frame.getByText(/^Type :/).click();
  await button(frame, 'Personnaliser').click();
  await frame.locator('input.mcop-edit').fill('taïga');
  const biomes = await frame.getByRole('option').allInnerTexts();
  await page.screenshot({ path: `${root}/${kind}-biomes.png` });
  check(`${kind}: Single Biome's search`, biomes.length >= 3 && biomes.every((b) => /taïga/i.test(b)), biomes);
  await button(frame, 'Annuler').click();
  if (kind === 'private') {
    // (created again with an experiment: the game asks first; Escape, its No, is back at the creation)
    await frame.getByRole('button', { name: 'Créer un nouveau monde' }).click();
    const asked = await frame.getByText('Attention ! Ces réglages utilisent des fonctionnalités expérimentales').waitFor({ timeout: 5000 }).then(() => true, () => false);
    await page.screenshot({ path: `${root}/private-warning.png` });
    await page.keyboard.press('Escape');
    check('private: created again with an experiment, asked first, Escape back to the creation', asked && await frame.getByRole('tab', { name: 'Monde' }).waitFor({ timeout: 5000 }).then(() => true, () => false), asked);
  }
  await button(frame, 'Annuler').click();
}

try {
  const options = { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR' };
  if (user) {
    const context = await browser.newContext(options);
    const api = (where, init = {}) => context.request.fetch(`${base}${where}`, { ...init, headers: { Origin: base, 'Content-Type': 'application/json', ...init.headers } });
    const login = await api('/api/account/login', { method: 'POST', data: { username: user, password } });
    if (!login.ok()) throw new Error(`login: ${login.status()}`);
    const worlds = `/api/minecraft/${encodeURIComponent(name)}/worlds`, list = async () => (await (await api(worlds)).json()).worlds ?? [];
    const player = `Cw${Math.random().toString(36).slice(2, 8)}`, title = `Création ${player}`;
    cleanup = async () => { for (const w of await list()) if (w.name === title) await api(`${worlds}/${w.id}`, { method: 'DELETE' }); };
    const { page, frame } = await open(context, player);
    await customize(page, frame, 'private', title);
    await inWorld(page, frame, 'private');
    const world = (await list()).find((w) => w.name === title), settings = await (await api(`${worlds}/${world.id}/options`)).json();
    check('private: the rules and experiments of its server', settings.gameRules?.keep_inventory === 1 && JSON.stringify(settings.experiments) === '["trade_rebalance"]' && settings.bonusChest, { keep: settings.gameRules?.keep_inventory, experiments: settings.experiments });
    const distance = (value) => frame.evaluate((v) => new Promise((resolve) => { const t = setTimeout(() => resolve(null), 8000); window.bot._client.on('simulation_distance', (p) => { clearTimeout(t); resolve(p.distance); }); window.options.simulationDistance = v; }), value);
    const near = await distance(5);
    check('private: the simulation distance follows the option while it runs', near === 5, near);
    let icon = null;
    for (let i = 0; i < 30 && !icon; i++) { icon = (await (await api(`${worlds}/${world.id}`)).json()).world?.icon; if (!icon) await page.waitForTimeout(500); }
    check('private: its icon taken', icon);
    await saveAndQuit(page, frame);
    await recreate(page, frame, 'private', title);
    // (the world deleted: the next check finds none, as this one did)
    await cleanup(); cleanup = async () => {};
    await context.close();
  }
  const context = await browser.newContext(options), player = `Cb${Math.random().toString(36).slice(2, 8)}`, title = `Navigateur ${player}`;
  const { page, frame } = await open(context, player);
  await customize(page, frame, 'browser', title);
  await inWorld(page, frame, 'browser');
  check('browser: its rule', await frame.evaluate(() => window.localServer.gameRule('keep_inventory')) === true);
  await page.waitForTimeout(4000);
  await saveAndQuit(page, frame);
  await recreate(page, frame, 'browser', title);
  console.log(`EXTERNAL ${JSON.stringify([...external])}`);
  console.log(`RESULT ${results.length && results.every(Boolean) && !external.size ? 'ok' : 'fail'}`);
} catch (e) {
  for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${root}/failed-${i}.png` }).catch(() => {});
  console.log(`RESULT fail: ${e.message}`);
} finally {
  clearTimeout(deadline);
  if (errors.length) console.log(`PAGE ERRORS ${JSON.stringify(errors.slice(0, 10))}`);
  await cleanup().catch(() => {});
  await browser.close();
}
