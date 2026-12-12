// Browser check of Open to LAN on a Minecraft port (docs/browser-ports.md, "Minecraft ports", "Open to LAN"), its browser
// world kind: a host — a guest of the site, so the client's own single player — creates a flat survival world (the game's
// Create New World, src-patches/0073-sp-world-screens.patch: World tab, World Type: Superflat), opens it to LAN from the
// Game Menu with the other players' game mode set to Creative and reads the code the chat gives; a second player (another
// browser context, in French) finds the world in Multiplayer ("Monde en réseau local") and joins it; both see each other,
// the guest in creative from its login on (its world shown before its first chunks have all come: the mode read then),
// with the name they chose; the world is not saved to the guest's servers list or its history (its client storage,
// localStorage or cookies: SAVED false); the world sends each player the chunks of their own render distance past the
// first ones (VIEW: Space Squid's view of each — the client information of their configuration phase, the host's own
// kept from its login, its in-memory connection made before the world's modules listen — equal to the render distance
// each chose, the host 3 and the guest 4 — a software-rendered browser's default, 2, is the world's view-distance —,
// and the guest's chunks, more than the first square of the world's). The requests either page made outside the site
// are listed (EXTERNAL: none expected — no p2p.mcraft.fun, no dns.google). Screenshots in
// /tmp/orthros-scratch/minecraft-check-lan/.
// The site's guests must reach the version (a dev server, or the machine's own loopback port of a server with libraries).
//   tools/with-browser-slot.sh node tools/minecraft/check-lan.mjs <manifest> --url http://127.0.0.1:8386
import fs from 'node:fs';
import { chromium } from 'playwright';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [name] = args;
if (!name || name.startsWith('--')) { console.error('usage: check-lan.mjs <manifest> [--url u]'); process.exit(2); }
const base = arg('--url') ?? 'http://127.0.0.1:8080', out = '/tmp/orthros-scratch/minecraft-check-lan';
fs.mkdirSync(out, { recursive: true });
const deadline = setTimeout(() => { console.log('RESULT fail: deadline'); process.exit(1); }, 540000);
const listed = (await (await fetch(`${base}/api/manifests`)).json()).find((m) => m.name === name);
if (!listed?.available || listed.runtime !== 'minecraft') throw new Error(`${name} is not an available Minecraft version`);
const browser = await chromium.launch({ headless: true, channel: 'chromium' });
const external = new Map(), errors = [];
const t0 = Date.now(), step = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${m}`);
try {
  /** A player on the page: its name chosen, Play — the client's frame. */
  const open = async (who, locale, renderDistance) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.on('request', (r) => { const u = new URL(r.url()); if (['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol) && u.host !== new URL(base).host) external.set(u.origin, r.url()); });
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`${who} console: ${m.text().slice(0, 300)}`); });
    await page.goto(`${base}${listed.launchUrl}`);
    await page.waitForSelector('#mcName');
    await page.fill('#mcName', who);
    await page.click('#play');
    for (let i = 0; i < 120; i++) {
      const frame = page.frames().find((x) => /\/app\/(.+\/)?index\.html/.test(x.url()));
      if (!frame) { await page.waitForTimeout(500); continue; }
      // (its render distance, before it joins: the client information its connection sends)
      await frame.waitForFunction(() => !!window.options, null, { timeout: 90000 });
      await frame.evaluate((n) => { window.options.renderDistance = n; }, renderDistance);
      return { page, frame };
    }
    throw new Error('no client frame');
  };
  // (in the world: its player there and the game loaded — the client hides the top screen once its loading ends)
  const spawned = (p) => p.page.waitForFunction(() => { const w = document.getElementById('game')?.contentWindow; return !!w?.bot?.entity?.position && !!w.miscUiState?.gameLoaded; }, null, { timeout: 180000 });
  const run = Math.random().toString(36).slice(2, 6), hostName = `LanHost${run}`, guestName = `LanGuest${run}`;

  const host = await open(hostName, 'en-US', 3);
  await host.frame.locator('[data-test-id="singleplayer-button"]').click({ timeout: 90000 });
  // (the game's Create New World — at once, as the game opens it when there is no world —: World, World Type until
  // Superflat; a release before 0073 had the client's own screen, its World Type cycling to flat)
  const create = host.frame.getByText(/^Create( New World)?$/);
  await create.first().waitFor({ timeout: 60000 });
  const older = host.frame.getByText('World Type: default', { exact: true });
  if (await older.count()) await older.click();
  else {
    await host.frame.getByText(/^World$/).first().click();
    const type = host.frame.getByText(/^World Type: /).first();
    for (let i = 0; i < 6 && !/Superflat/.test(await type.textContent()); i++) await type.click();
  }
  await create.first().click();
  await spawned(host);
  step('host in its world');
  await host.page.waitForTimeout(3000);
  const lanButton = host.frame.getByText('Open to LAN', { exact: true });
  const worldOptions = host.frame.getByText('World Options...', { exact: true });
  const lanMenu = lanButton.or(worldOptions).first();
  for (let i = 0; i < 5 && !await lanMenu.isVisible(); i++) {
    await host.frame.evaluate(() => { if (window.activeModalStack.at(-1)?.reactType !== 'pause-screen') window.showModal({ reactType: 'pause-screen' }); });
    await lanMenu.waitFor({ timeout: 3000 }).catch(() => {});
  }
  if (await worldOptions.isVisible()) {
    await worldOptions.click();
    const commands = host.frame.getByText(/^(?:Allow )?Commands: (Off|No)$/i).first();
    if (await commands.isVisible()) await commands.click();
    const mode = host.frame.getByText(/^Default Game Mode: /).first();
    for (let i = 0; i < 4 && !/Creative/.test(await mode.textContent()); i++) await mode.click();
    await host.frame.getByText(/^LAN: (Off|No)$/i).first().click();
    await host.page.screenshot({ path: `${out}/1-lan-screen.png` });
    await host.frame.getByText('Apply Changes', { exact: true }).click();
  } else {
    await lanButton.click({ timeout: 10000 });
    const mode = host.frame.getByText(/^Game Mode: /);
    await mode.waitFor({ timeout: 10000 });
    for (let i = 0; i < 4 && !/Creative/.test(await mode.textContent()); i++) await mode.click();
    console.log('LAN SCREEN', JSON.stringify(await host.frame.locator('.screen-content').first().innerText()));
    await host.page.screenshot({ path: `${out}/1-lan-screen.png` });
    await host.frame.getByText('Start LAN World', { exact: true }).click();
  }
  await host.frame.getByText(/Local game hosted with the code/).first().waitFor({ state: 'attached', timeout: 20000 });
  const line = await host.frame.evaluate(() => /Local game hosted with the code \S*/.exec(document.body.textContent)?.[0] ?? '');
  const code = /\[([A-Z0-9]{6})\]/.exec(line)?.[1];
  step(`CHAT "${line}"`);
  await host.page.screenshot({ path: `${out}/2-host-chat.png` });

  const guest = await open(guestName, 'fr-FR', 4);
  await guest.frame.locator('[data-test-id="servers-screen-button"]').click({ timeout: 90000 });
  const row = guest.frame.locator('.server-row', { hasText: `${hostName} - ` }).first();
  await row.waitFor({ timeout: 30000 });
  console.log('LIST ROW', JSON.stringify(await row.innerText()));
  await guest.page.screenshot({ path: `${out}/3-guest-list.png` });
  await row.dblclick();
  await spawned(guest);
  step('guest in the host\'s world');
  const state = (p) => p.page.evaluate(() => { const b = document.getElementById('game').contentWindow.bot; return { mode: b.game.gameMode, players: Object.keys(b.players) }; });
  // (its mode the moment its world shows: the host's, given in the login)
  const shownMode = (await state(guest)).mode;
  console.log('GUEST MODE when its world showed', shownMode);
  // (each in the other's player list: up to 20 s — a loaded machine's guest had none yet 3 s after spawning)
  let g, h;
  for (let i = 0; i < 20; i++) {
    await guest.page.waitForTimeout(1000);
    [g, h] = [await state(guest), await state(host)];
    if (g.players.includes(hostName) && h.players.includes(guestName)) break;
  }
  console.log('GUEST', JSON.stringify(g), 'HOST', JSON.stringify(h));
  // (the host's world sends each player the rest of their render distance after the first chunks: up to 30 s)
  const views = () => host.page.evaluate(() => {
    const server = document.getElementById('game').contentWindow.localServer;
    const first = (2 * (server?.options?.['view-distance'] ?? 8) + 1) ** 2;
    return { first, players: (server?.players ?? []).map((p) => ({ name: p.username, view: p.view, chunks: Object.keys(p.loadedChunks ?? {}).length })) };
  });
  let view;
  for (let i = 0; i < 30; i++) {
    view = await views();
    const guestView = view.players.find((p) => p.name === guestName);
    if (guestView && guestView.chunks > view.first) break;
    await guest.page.waitForTimeout(1000);
  }
  const hostView = view.players.find((p) => p.name === hostName);
  const guestView = view.players.find((p) => p.name === guestName);
  const viewOk = view.players.length === 2 && hostView?.view === 3 && guestView?.view === 4
    && guestView.chunks > view.first;
  console.log('VIEW', JSON.stringify(view));
  // (the game saves no LAN world — its code lasts one session —: not in the client's servers list nor its history, in
  // its localStorage or its cookies; any other entry naming the world is listed)
  const naming = await guest.frame.evaluate((needle) => [
    ...Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]),
    ...document.cookie.split(';').map((c) => c.trim().split('=')).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]),
  ].filter(([, v]) => String(v).toLowerCase().includes(needle)).map(([k, v]) => [k, String(v).slice(0, 200)]), `lan-${code?.toLowerCase()}`);
  const saved = naming.some(([k]) => /(^|:)(serversList|serversHistory|serverConnectionHistory)$/.test(k));
  console.log('SAVED', saved, JSON.stringify(naming));
  await guest.page.screenshot({ path: `${out}/4-guest-joined.png` });
  console.log(`EXTERNAL ${JSON.stringify([...external.values()])}`);
  if (errors.length) console.log(`PAGE ERRORS ${JSON.stringify(errors.slice(0, 10))}`);
  const ok = !!code && g.mode === 'creative' && shownMode === 'creative' && h.players.includes(guestName) && g.players.includes(hostName) && !saved && viewOk && external.size === 0;
  console.log(`RESULT ${ok ? 'ok' : 'fail'}`);
} catch (e) {
  console.log(`RESULT fail: ${e.message}`);
  for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: `${out}/fail-${i}.png` }).catch(() => {});
  console.log(`EXTERNAL ${JSON.stringify([...external.values()])}`);
  if (errors.length) console.log(`PAGE ERRORS ${JSON.stringify(errors.slice(0, 10))}`);
} finally { clearTimeout(deadline); await browser.close(); }
