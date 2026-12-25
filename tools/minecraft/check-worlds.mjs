// Browser check of a Minecraft port's private worlds (docs/browser-ports.md, "Minecraft ports", "Private worlds"): a
// signed-in player (--account <name>, an Orthros account with the game and no private world yet; its password in the
// environment, ORTHROS_CHECK_PASSWORD, not on the command line where ps shows it) chooses a name on the page, opens
// Single player — no world anywhere: the game's world creation opens by itself —, creates a creative superflat world,
// plays it (its server started by the worlds' manager, joined through the gateway; the loading screen's "Preparing spawn
// area" read), breaks a block and places one (a stone its commands give), saves and quits from the pause menu (the
// game's "Save and Quit to Title"), then plays it again — with --restart once its server has stopped, the world read
// back from its files — and finds both as it left them. Then Edit World's Optimize World (the game's question, "I Know
// What I'm Doing!": no copy) runs to its end and brings the list back, the world in its server's version. Last, the world
// deleted and this browser said to keep worlds of its own, Single player shows the list with its two tabs, not the
// creation, and the browser's tab stays a list; the session lost — the tabs go —, then back: they come back at the next
// visit, no reload. Where the version plays no world of the browser (minecraft.worlds.browserWorlds false): no tab, but a
// line that leads to the worlds this browser still keeps, a list whose first button copies; a world of the browser asked
// for all the same is refused; the session lost, the list says to sign in, and is back with it. With --guest <code>: the same as a visitor without an account who enters that access code — a guest
// account (D173), its worlds played under its own name, "Invite…" —; with --account too, the guest signs in to that
// account at the end, in the page: a world it made is the account's, in the client's list at once. Evidence
// (screenshots) under /tmp/orthros-scratch/minecraft-check-worlds-<manifest>/. Its browser is French: the client's own
// buttons are found by their English or their French (releases with 0031-french-interface.patch show the latter).
// --net <KB/s>: the page's link slowed to that rate (and 100 ms) — a first visit on a slow connection: the bytes the page
// took over HTTP before the new world was drawn (BYTES), then the link watched 30 s in the world (THIN, part of RESULT):
// the game's own server times a player out 15 s after a keep-alive left unanswered (Paper: 30 s) and sends its chunks in
// batches the client paces (chunk_batch_received) — the keep-alives and batches that came, how long the server's answers
// took behind them (`answers`, ms), and the player still there.
// --distance <n>: the player's render distance set before the world is created — this headless browser is a weak GPU
// to the client (its default then 2, a computer's 10): what a slow link carries depends on it. --terrain: the default
// world type instead of superflat — real terrain, whose chunks weigh several times a flat one's (a superflat area at
// distance 8 came whole before the player spawned, ~0.7 KB a column: nothing for a slow link to carry after).
// --requests <file>: the requests until the new world was drawn, as check.mjs writes them (first-download.mjs --requests).
// Start it through the browser slot guard:
//   ORTHROS_CHECK_PASSWORD=… tools/with-browser-slot.sh node tools/minecraft/check-worlds.mjs <manifest> --account <name>
//     | --guest <code> [--account <name>]
//     [--url http://127.0.0.1:8080] [--restart] [--deadline 400] [--net <KB/s>] [--distance <n>] [--terrain] [--requests <file>]
import fs from 'node:fs';
import { chromium } from 'playwright';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [name] = args, user = arg('--account') ?? '', password = process.env.ORTHROS_CHECK_PASSWORD ?? '', code = arg('--guest');
if (!name || name.startsWith('--') || (!code && !user) || (user && !password)) { console.error('usage: ORTHROS_CHECK_PASSWORD=… check-worlds.mjs <manifest> --account <name> | --guest <code> [--account <name>] [--url u] [--restart]'); process.exit(2); }
const base = arg('--url') ?? 'http://127.0.0.1:8080', root = `/tmp/orthros-scratch/minecraft-check-worlds-${name}`;
fs.mkdirSync(root, { recursive: true }); process.env.TMPDIR = root;
const deadline = setTimeout(() => { console.log('RESULT fail: deadline'); process.exit(1); }, Number(arg('--deadline') ?? 400) * 1000);
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1), log = (m) => console.log(`[${at()} s] ${m}`);

const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const external = new Map(), errors = [], consoleErrors = [];
let worldId = null, context = null, page = null;
try {
  context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR' });
  const api = (path, init = {}) => context.request.fetch(`${base}${path}`, { ...init, headers: { Origin: base, 'Content-Type': 'application/json', ...init.headers } });
  const login = code ? await api('/api/account/redeem', { method: 'POST', data: { code } }) : await api('/api/account/login', { method: 'POST', data: { username: user, password } });
  if (!login.ok()) throw new Error(`login: ${login.status()} ${await login.text()}`);
  const worlds = `/api/minecraft/${encodeURIComponent(name)}/worlds`;
  // (the version as this account sees it: through the public front, a site whose libraries are invite-only lists to a
  // visitor not signed in none of its games)
  const listed = (await (await api('/api/manifests')).json()).find((m) => m.name === name);
  if (listed?.runtime !== 'minecraft') throw new Error(`${name} is not a Minecraft version here`);
  page = await context.newPage();
  // (--net: the game's own traffic too — its WebSocket's frames received, their bytes)
  const ws = { bytes: 0, frames: 0 };
  if (arg('--net')) {
    const cdp = await context.newCDPSession(page), rate = Number(arg('--net')) * 1024;
    await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: rate, uploadThroughput: rate });
    cdp.on('Network.webSocketFrameReceived', ({ response: f }) => { ws.frames++; ws.bytes += f.opcode === 2 ? Math.floor(f.payloadData.length * 3 / 4) : f.payloadData.length; });
  }
  page.on('request', (r) => { const u = new URL(r.url()); if (['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) && u.origin !== base && !u.origin.startsWith(base.replace(/^http/, 'ws'))) external.set(u.origin, r.url()); });
  page.on('pageerror', (e) => errors.push(e.message));
  // (the bytes it took over HTTP — compressed, headers included — until the new world was drawn)
  let bytes = 0, counting = true;
  const requests = [];
  page.on('requestfinished', async (r) => { try {
    const z = await r.sizes(), n = z.responseBodySize + z.responseHeadersSize, t = r.timing(); if (!counting) return;
    bytes += n; requests.push({ url: r.url().replace(base, ''), start: Math.round(t.startTime - t0) / 1000, end: Math.round(t.startTime + t.responseEnd - t0) / 1000, KB: Math.round(n / 102.4) / 10 });
  } catch { /* gone */ } });
  page.on('console', (m) => { if (m.type() === 'error' && consoleErrors.length < 10) consoleErrors.push(m.text().slice(0, 300)); });
  await page.goto(`${base}${listed.launchUrl}`);
  await page.waitForSelector('#mcName');
  const player = `Wc${Math.random().toString(36).slice(2, 8)}`;
  await page.fill('#mcName', player);
  await page.click('#play');
  const client = async () => { for (let i = 0; i < 120; i++) { const f = page.frames().find((x) => /\/app\/(.+\/)?index\.html/.test(x.url())); if (f) return f; await page.waitForTimeout(500); } throw new Error('no client frame'); };
  let frame = await client();
  // (--distance <n>: the player's render distance set first — SwiftShader is a weak GPU to the client, whose default
  // is then 2, against a computer's 10: what a slow link carries depends on it)
  if (arg('--distance')) {
    await frame.waitForFunction(() => !!window.options, null, { timeout: 90000 });
    log(`render distance ${await frame.evaluate((d) => { window.options.renderDistance = d; return window.options.renderDistance; }, Number(arg('--distance')))}`);
  }
  const spawned = async (what, since) => {
    await frame.waitForFunction(() => !!window.bot?.entity?.position && window.bot.game?.gameMode, null, { timeout: 180000 });
    // (the world drawn: chunks meshed by the renderer — with data of another version than the client's, none are)
    await frame.waitForFunction(() => Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length > 0, null, { timeout: 60000 }).catch(() => {});
    const state = await frame.evaluate(() => ({ pos: Object.values(window.bot.entity.position).map((v) => Math.floor(v)), mode: window.bot.game.gameMode, name: window.bot.username, version: window.bot.version, drawn: Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length }));
    log(`${what} in ${((Date.now() - since) / 1000).toFixed(1)} s: in the world ${JSON.stringify(state)}`);
    return state;
  };
  // (Single player: no world on Orthros nor in this new browser: the game's world creation opens by itself)
  await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  // (the name field: its placeholder until the game's tabbed screen, its label since — src-patches/0073-sp-world-screens.patch)
  const creation = frame.locator('input[placeholder="Nom du monde"], input[aria-label="Nom du monde"]'), list = frame.getByText(/^(Create New World|Créer un nouveau monde)$/);
  await creation.or(list).first().waitFor({ timeout: 30000 });
  // (the list shows while the client asks whether this browser keeps worlds: the creation follows within a moment)
  const createdByItself = await creation.waitFor({ timeout: 10000 }).then(() => true, () => false);
  log(`no world anywhere: ${createdByItself ? 'the world creation opened by itself' : 'the list'}`);
  if (!createdByItself) await list.click();
  const created = Date.now();
  await creation.fill(`Vérification ${player}`);
  // (creative, superflat: the game mode button twice — survie, hardcore, créatif —, the type once, on the World tab when
  // the screen has the game's tabs)
  for (let i = 0; i < 2; i++) await frame.getByText(/^Mode de jeu/).click();
  const worldTab = frame.getByRole('tab', { name: 'Monde' });
  if (await worldTab.count()) await worldTab.click();
  if (!args.includes('--terrain')) await frame.getByText(/^Type :/).click();
  await page.screenshot({ path: `${root}/create.png` });
  await frame.getByRole('button', { name: 'Créer un nouveau monde' }).click();
  // (the loading screen while its server starts: the game's text, its percent sign single)
  const preparing = await frame.getByText(/Préparation de la zone d'apparition/).first().textContent({ timeout: 20000 }).catch(() => null);
  log(`loading screen: ${JSON.stringify(preparing)}`);
  const first = await spawned('created and joined', created);
  counting = false;
  log(`BYTES ${Math.round(bytes / 1024)} KB over HTTP before the world was drawn`);
  if (arg('--requests')) fs.writeFileSync(arg('--requests'), JSON.stringify({ manifest: name, engine: listed.version, net: arg('--net') ?? null, join: (created - t0) / 1000, shown: +at(), requests }, null, 1));
  worldId = (await (await api(`/api/minecraft/${encodeURIComponent(name)}/worlds`)).json()).worlds?.find((w) => w.name === `Vérification ${player}`)?.id;
  // (--net: the slow link watched 30 s in the world — keep-alives answered, chunk batches received, still connected)
  let thin = null;
  if (arg('--net')) {
    log(`WS ${Math.round(ws.bytes / 1024)} KB in ${ws.frames} frames of the game's WebSocket before the world was drawn`);
    const ws0 = ws.bytes;
    await frame.evaluate(() => {
      const r = window.__linkCheck = { keepAlives: 0, batchStarts: 0, batches: 0, batchChunks: 0, columns: 0, end: null, kicked: null }, c = window.bot._client;
      c.on('keep_alive', () => { r.keepAlives++; });
      c.on('chunk_batch_start', () => { r.batchStarts++; });
      c.on('chunk_batch_finished', (p) => { r.batches++; r.batchChunks += Number(p?.batchSize) || 0; });
      c.on('map_chunk', () => { r.columns++; });
      window.bot.on('end', (reason) => { r.end = String(reason); });
      window.bot.on('kicked', (reason) => { r.kicked = typeof reason === 'string' ? reason : JSON.stringify(reason); });
      // (how long the server's answers take behind the land, one asked at a time: landPace, mineflayer's blocks.js)
      const waits = []; r.answers = () => { const l = waits.sort((a, b) => a - b), at = (q) => Math.round(l[Math.min(l.length - 1, Math.floor(l.length * q))]); return l.length ? { n: l.length, p50: at(0.5), p95: at(0.95), max: at(1) } : null; };
      (async () => { while (!r.end && waits.length < 1000) { const t = performance.now(); if (await window.bot.pingServer() < 0) return; waits.push(performance.now() - t); await new Promise((next) => { setTimeout(next, 150); }); } })();
    });
    await page.waitForTimeout(30000);
    thin = await frame.evaluate(() => ({ ...window.__linkCheck, answers: window.__linkCheck.answers(), inWorld: !!window.bot?.entity?.position, drawn: Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length }));
    thin.wsKB = Math.round((ws.bytes - ws0) / 1024);
    log(`THIN ${thin.inWorld && !thin.end && !thin.kicked ? 'ok' : 'FAIL'} 30 s in the world: ${JSON.stringify(thin)}`);
  }
  // (as the player does it, with the client's own mouse: a block of the ground beside the player broken — creative: at
  // once —, then a stone given by a command — commands are allowed in a creative world — placed on the ground)
  await page.waitForTimeout(3000);
  const dug = await frame.evaluate(async () => {
    const b = window.bot, V = b.entity.position.constructor, p = b.entity.position.floored(), sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
    const click = async (at, button) => {
      await b.lookAt(new V(at.x + 0.5, at.y + 1, at.z + 0.5), true); await sleep(300);
      b[`${button}ClickStart`](); await sleep(300); b[`${button}ClickEnd`](); await sleep(1500);
    };
    const target = p.offset(2, -1, 0), was = b.blockAt(target)?.name;
    await click(target, 'left');
    // (the stone waited for: on a slow link still busy with the area's chunks, the answer comes behind them)
    b.chat('/give @s minecraft:stone 1');
    for (let i = 0; i < 30 && !b.inventory.slots.some((s) => s?.name === 'stone'); i++) await sleep(500);
    await sleep(500);
    b.setQuickBarSlot(b.inventory.slots.findIndex((s) => s?.name === 'stone') - 36);
    const ground = p.offset(0, -1, 2);
    await click(ground, 'right');
    return { at: [target.x, target.y, target.z], was, now: b.blockAt(target)?.name, placed: [ground.x, ground.y + 1, ground.z], placedNow: b.blockAt(ground.offset(0, 1, 0))?.name };
  });
  log(`dug ${JSON.stringify(dug)}`);
  await page.screenshot({ path: `${root}/dug.png` });
  // (the pause menu: the world paused; its "Save and Quit to Title" — asked again while the game closes it at once, as
  // check-lan.mjs does)
  const saveAndQuit = async () => {
    const quit = frame.getByText('Sauvegarder et quitter la partie');
    for (let i = 0; i < 5 && !await quit.isVisible(); i++) {
      await frame.evaluate(() => { if (window.activeModalStack.at(-1)?.reactType !== 'pause-screen') window.showModal({ reactType: 'pause-screen' }); });
      await quit.waitFor({ timeout: 3000 }).catch(() => {});
    }
    // (a page at 1 frame a second, its world full of animals under SwiftShader: the click waits for its frames, a minute or more)
    await quit.click({ timeout: 120000 });
    await page.waitForTimeout(3000);
    frame = await client();
  };
  await saveAndQuit();
  if (args.includes('--restart')) {
    // (its server stopped — a minute after the quit —: the world read back from its files at the next start)
    for (let i = 0; i < 120; i++) { const w = (await (await api(`/api/minecraft/${encodeURIComponent(name)}/worlds/${worldId}`)).json()).world; if (w?.state === 'stopped') break; await page.waitForTimeout(1000); }
    log('its server stopped');
  }
  await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  await frame.getByText(`Vérification ${player}`).first().click({ timeout: 30000 });
  await page.screenshot({ path: `${root}/list.png` });
  const again = Date.now();
  await frame.getByText(/^(Load World|Jouer dans ce monde)$/).click();
  const second = await spawned('played again', again);
  await page.waitForTimeout(3000);
  const [still, kept] = await frame.evaluate((ps) => ps.map((p) => window.bot.blockAt(new window.bot.entity.position.constructor(p[0], p[1], p[2]))?.name), [dug.at, dug.placed]);
  log(`now: the dug block ${still}, the placed one ${kept}`);
  await page.screenshot({ path: `${root}/again.png` });
  await saveAndQuit();
  // (Edit World → Optimize World, the game's question answered "I Know What I'm Doing!" — no copy —: its progress screen
  // until its server has upgraded every chunk, then the list, as the game's; the world's version its server's)
  await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  const row = frame.locator('div[tabindex="0"]', { hasText: `Vérification ${player}` }).first();
  await row.click({ timeout: 30000 });
  await frame.getByRole('button', { name: 'Modifier' }).click();
  await frame.getByRole('button', { name: 'Optimiser le monde' }).click();
  await frame.getByText('Effacer les données mises en cache').waitFor({ timeout: 10000 });
  await page.screenshot({ path: `${root}/optimize-question.png` });
  const optimizeAt = Date.now();
  await frame.getByRole('button', { name: 'Je sais ce que je fais !' }).click();
  await frame.getByText(/^Optimisation du monde "/).waitFor({ timeout: 30000 }).catch(() => {});
  await page.screenshot({ path: `${root}/optimizing.png` });
  await row.waitFor({ timeout: 180000 });
  const optimized = (await (await api(`/api/minecraft/${encodeURIComponent(name)}/worlds/${worldId}`)).json()).world;
  const rowText = await row.innerText();
  log(`optimized in ${((Date.now() - optimizeAt) / 1000).toFixed(1)} s: ${JSON.stringify(optimized?.optimize)}; ${JSON.stringify(rowText.split('\n').at(-1))}`);
  await frame.getByRole('button', { name: 'Retour' }).click();
  const version = await (await api(`/api/manifest/${encodeURIComponent(name)}`)).json(), browserWorlds = version.minecraft?.worlds?.browserWorlds !== false;
  // (no private world left, but worlds in this browser — its flag, as the client's own list sets it —: Single player
  // shows the list and its two tabs, not the creation; the browser's tab stays a list too)
  const gone = await api(`/api/minecraft/${encodeURIComponent(name)}/worlds/${worldId}`, { method: 'DELETE' });
  if (gone.ok()) worldId = null;
  await frame.evaluate(() => localStorage.setItem('hasLocalWorlds', '1'));
  await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  const browserTab = browserWorlds ? frame.getByText('Dans ce navigateur') : frame.getByText('Les voir');
  await browserTab.waitFor({ timeout: 30000 });
  await page.waitForTimeout(3000);
  const listKept = !await creation.isVisible() && await frame.getByText(/^(Tes|Vos) mondes \(Orthros\)$/).isVisible() === browserWorlds;
  await page.screenshot({ path: `${root}/tabs.png` });
  await browserTab.click();
  await page.waitForTimeout(3000);
  let browserTabKept = await frame.getByText(/^(Select Saved World|Choix du monde)$/).isVisible();
  await page.screenshot({ path: `${root}/browser-worlds.png` });
  if (!browserWorlds) {
    browserTabKept &&= await frame.getByRole('button', { name: 'Copier vers Orthros…' }).isVisible();
    // (back to the private worlds, then a world of this browser asked for, as a link or a dropped folder does; the list just read said
    // that this browser keeps none: its flag again, else the line goes and, with no private world either, the creation opens by itself)
    const keeps = () => frame.evaluate(() => localStorage.setItem('hasLocalWorlds', '1'));
    await keeps(); await frame.getByRole('button', { name: 'Retour' }).click();
    browserTabKept &&= await browserTab.waitFor({ timeout: 10000 }).then(() => true, () => false);
    await frame.evaluate(() => window.dispatchEvent(new CustomEvent('singleplayer', { detail: { levelName: 'Interdit', version: '1.21.4' } })));
    const refused = await frame.getByText('Ici, les mondes se jouent sur Orthros').first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    log(`a world of this browser asked for: ${refused ? 'refused' : 'NOT refused'}`);
    await page.screenshot({ path: `${root}/refused.png` });
    browserTabKept &&= refused && !await frame.evaluate(() => !!window.localServer);
    await keeps(); await frame.getByRole('button', { name: /^(Retour|Back|Annuler|Cancel)/ }).last().click();
    if (!await browserTab.isVisible()) await frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 30000 });
    await browserTab.waitFor({ timeout: 30000 });
  }
  log(`worlds in this browser only: ${listKept ? `the list ${browserWorlds ? 'with its tabs' : 'without tabs'}` : 'NOT the list'}; ${browserWorlds ? 'its tab' : 'the worlds left there'}: ${browserTabKept ? 'a list' : 'NOT a list'}`);
  // (the session lost while the page runs: the account's list refused, the tabs gone — this browser keeps no world: the
  // game's world creation may open over it —; back: there at the next visit)
  // (without tabs: the list says to sign in, no world can be made)
  const tab = browserWorlds ? frame.getByText(/^(Tes|Vos) mondes \(Orthros\)$/) : frame.getByText(/^(Select Saved World|Choix du monde)$/);
  const cookies = await context.cookies();
  await context.clearCookies();
  let tabsGone;
  if (browserWorlds) {
    await tab.click();
    tabsGone = await tab.waitFor({ state: 'detached', timeout: 15000 }).then(() => true, () => false);
  } else {
    await frame.getByRole('button', { name: 'Retour' }).click();
    await frame.locator('[data-test-id="singleplayer-button"]').click();
    tabsGone = await frame.getByText('Connectez-vous à Orthros pour jouer en solo.').waitFor({ timeout: 15000 }).then(() => true, () => false)
      && await frame.getByRole('button', { name: 'Créer un nouveau monde' }).isDisabled();
    await page.screenshot({ path: `${root}/signed-out.png` });
  }
  await context.addCookies(cookies);
  await page.waitForTimeout(2000);
  // (a world of the account's the list shows then — a guest's, for the sign-in below too —: with none anywhere, the
  // game's creation opens by itself over the list as soon as it is read, its tabs seen for an instant or not at all)
  const made = (await (await api(worlds, { method: 'POST', data: { name: `Invité ${player}` } })).json()).world;
  worldId = made?.id ?? null;
  await frame.getByRole('button', { name: /^(Retour|Annuler)$/ }).last().click();
  await frame.locator('[data-test-id="singleplayer-button"]').click();
  const tabsBack = await tab.waitFor({ timeout: 15000 }).then(() => true, () => false);
  await page.screenshot({ path: `${root}/tabs-back.png` });
  // (and they stay: the account's world listed, no creation over it)
  const listBack = tabsBack && await frame.getByText(`Invité ${player}`).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
  await page.waitForTimeout(1000);
  const stayed = listBack && await tab.isVisible() && !await creation.isVisible();
  log(`session lost: the tabs ${tabsGone ? 'gone' : 'NOT gone'}; back: ${tabsBack ? 'the tabs back' : 'the tabs NOT back'}${stayed ? ', the account\'s list kept' : `, the list NOT kept (${JSON.stringify(await frame.evaluate(() => window.activeModalStack.map((m) => m.reactType)))})`}`);
  // (the guest signs in to an account from the page — its Account window's own call —: its world is the account's, the
  // list open in the client read again, the account's other worlds with it)
  let merged = true;
  if (code && user) {
    await frame.getByText(`Invité ${player}`).first().waitFor({ timeout: 15000 });
    await page.evaluate(([u, p]) => import('/src/web/account.js').then((m) => m.signIn('login', u, p)), [user, password]);
    const names = (await (await api(worlds)).json()).worlds.map((w) => w.name);
    merged = names.includes(`Invité ${player}`);
    for (const n of names) merged &&= await frame.getByText(n, { exact: true }).first().waitFor({ timeout: 10000 }).then(() => true, () => false);
    await page.screenshot({ path: `${root}/merged.png` });
    log(`signed in to ${user}: its worlds ${JSON.stringify(names)}, the guest's with them, ${merged ? 'in the list' : 'NOT in the list'}`);
  }
  const ok = tabsGone && tabsBack && stayed && merged && first.name === second.name && /^Invite[0-9a-z]{10}$/.test(first.name) === !!code
    && createdByItself && preparing && !preparing.includes('%%') && listKept && browserTabKept
    && optimized?.optimize?.state === 'done' && rowText.includes(`Version : ${optimized.version}`)
    && first.drawn > 0 && second.drawn > 0 && first.mode === 'creative' && dug.now === 'air' && dug.placedNow === 'stone' && still === 'air' && kept === 'stone' && second.mode === 'creative'
    && (!thin || (thin.inWorld && !thin.end && !thin.kicked));
  console.log(`EXTERNAL ${JSON.stringify([...external.values()])}`);
  console.log(`RESULT ${ok ? 'ok' : 'fail'}`);
} finally {
  clearTimeout(deadline);
  if (errors.length) console.log(`PAGE ERRORS ${JSON.stringify(errors.slice(0, 10))}`);
  if (consoleErrors.length) console.log(`CONSOLE ERRORS ${JSON.stringify(consoleErrors)}`);
  await page?.screenshot({ path: `${root}/last.png` }).catch(() => {});
  if (worldId && context) await context.request.fetch(`${base}/api/minecraft/${encodeURIComponent(name)}/worlds/${worldId}`, { method: 'DELETE', headers: { Origin: base } }).catch(() => {});
  await browser.close();
}
