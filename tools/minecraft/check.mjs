// Browser check of a Minecraft port (docs/browser-ports.md, "Minecraft ports"): the home lists the version as available;
// on its page, each of --players guests (one browser context each: another device) chooses a name and plays — the web
// client loads in the page's frame on its main menu, Multiplayer shows the version's first server, Join, and
// the server then counts them online; a name reserved by the manifest (minecraft.reserved) is refused on the page. The
// requests the client made outside the site are listed (EXTERNAL): it should need none. The guests' browsers are French
// (fr-FR): when the release has its interface in the game's French — a language layer of its own (the client's
// window.translateText, src-patches/0031-french-interface.patch: uiLanguage.ts) and the game's French (its config's
// supportedLanguages) —, the first guest's interface must be in it (FRENCH, part of RESULT) — the title screen's buttons,
// its Options screen, the pause screen —, the game's own texts where it has them (menu.singleplayer "Solo", menu.game
// "Menu du jeu"…); a release before it is checked without (FRENCH: not in this release). Evidence (screenshots) under
// /tmp/orthros-scratch/minecraft-check-<manifest>/.
// Start it through the browser slot guard:
//   tools/with-browser-slot.sh node tools/minecraft/check.mjs <manifest> [--url http://127.0.0.1:8080] [--players 2]
//     [--version 26.1] [--seconds 20] [--deadline 240] [--net <KB/s>]
// --net: every page's link slowed to that rate (and 100 ms of latency) — a first visit on a slow connection. Each guest's
// world shown (the loading screen closed: SHOWN) and the bytes its page took over HTTP until then (BYTES: the client's
// files, its game data, textures…; the game's own WebSocket traffic apart) — what a first join costs a slow link.
// Each guest's terrain screen ("Chargement du terrain...", the client's levelLoad.ts): the time from its world's start
// (the player's first position: the client's "bot spawned" log) to that screen closing, and why it closed (TERRAIN) —
// the renderer's part of a join (first-terrain-meshing: 12.9 s at 85 KB/s before, the WASM mesher fetched only then).
// Its guests are not signed in: on a site whose libraries are invite-only (the live one) run it from the machine against
// the server's own loopback port (--url http://127.0.0.1:8095 for orthros.service), a local request without
// X-Forwarded-For reading every game; through the public front it would find the version in no library.
import fs from 'node:fs';
import { chromium } from 'playwright';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [name] = args;
if (!name || name.startsWith('--')) { console.error('usage: check.mjs <manifest> [--url u] [--players n] [--version v] [--seconds s]'); process.exit(2); }
const base = arg('--url') ?? 'http://127.0.0.1:8080', players = Number(arg('--players') ?? 2), seconds = Number(arg('--seconds') ?? 20);
const root = `/tmp/orthros-scratch/minecraft-check-${name}`;
fs.mkdirSync(root, { recursive: true }); process.env.TMPDIR = root;
const deadline = setTimeout(() => { console.log('RESULT fail: deadline'); process.exit(1); }, Number(arg('--deadline') ?? 240) * 1000);
const listed = (await (await fetch(`${base}/api/manifests`)).json()).find((m) => m.name === name);
if (!listed?.available || listed.runtime !== 'minecraft') throw new Error(`${name} is not an available Minecraft version: ${JSON.stringify(listed)}`);
const manifest = await (await fetch(`${base}/api/manifest/${encodeURIComponent(name)}`)).json();
const status = async () => (await (await fetch(`${base}/api/minecraft/${encodeURIComponent(name)}/status`)).json()).servers[0];
const before = await status();
console.log('SERVER', JSON.stringify(before));
if (!before.online) throw new Error('the server is not running');

const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] });
const external = new Map(), errors = [];
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1);
try {
  /** A guest on the page: its name chosen, Play — the page as it is then. */
  const open = async (who, version = arg('--version')) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR' });
    const page = await context.newPage();
    if (arg('--net')) {
      const cdp = await context.newCDPSession(page), rate = Number(arg('--net')) * 1024;
      await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: rate, uploadThroughput: rate });
    }
    // (the bytes it took over HTTP — body and headers as they came, compressed —, until its world showed)
    page.bytes = 0;
    // (the terrain screen: the client's logs at its world's start and when the screen closes)
    page.terrain = {};
    page.on('console', (m) => {
      const text = m.text();
      if (text.startsWith('bot spawned')) page.terrain.start ??= Date.now();
      else if (text.startsWith('Loading terrain: ') && !page.terrain.closed) page.terrain.closed = [Date.now(), text.slice(17)];
    });
    page.on('requestfinished', async (r) => { try { const z = await r.sizes(); if (page.shown === undefined) page.bytes += z.responseBodySize + z.responseHeadersSize; } catch { /* gone */ } });
    page.on('request', (r) => { const u = new URL(r.url()); if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return; if (u.origin !== base && !u.origin.startsWith(base.replace(/^http/, 'ws')) && !external.has(u.origin)) external.set(u.origin, r.url()); });
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    await page.goto(`${base}${listed.launchUrl}`);
    await page.waitForSelector('#mcName');
    await page.fill('#mcName', who);
    if (version) await page.selectOption('#mcVersion', version);
    await page.click('#play');
    return page;
  };
  /** The client's frame in the page. */
  const clientFrame = async (page) => { for (let i = 0; i < 120; i++) { const f = page.frames().find((x) => /\/app\/(.+\/)?index\.html/.test(x.url())); if (f) return f; await page.waitForTimeout(500); } throw new Error('no client frame'); };
  /**
   * Whether the client in `frame` has its interface in French: a language layer of its own (window.translateText, which
   * releases before 0031-french-interface.patch lack) and the game's French among its languages.
   */
  const frenchInterface = (frame) => frame.evaluate(() => typeof window.translateText === 'function'
    && (window.miscUiState?.appConfig?.supportedLanguages ?? []).some((l) => String(l).startsWith('fr_fr')));
  /** The texts of the client's interface the French check reads: the title screen's buttons and its Options screen. */
  const french = {};
  let hasFrench = false;
  const menuTexts = async (page, frame) => {
    const text = async (selector) => (await frame.locator(selector).first().textContent({ timeout: 30000 }))?.trim();
    try {
      french.menu = [await text('[data-test-id="singleplayer-button"]'), await text('[data-test-id="servers-screen-button"]')];
      await page.screenshot({ path: `${root}/menu.png` });
      await frame.locator('[data-test-id="options-button"]').click({ timeout: 10000 });
      // (the game's Options screen — a release with src-patches/0074-options-screens.patch, .mc-options-screen — or the
      // client's tabbed settings before it)
      const options = frame.locator('.mc-options-screen, .settings-screen').first();
      await options.waitFor({ timeout: 10000 });
      french.options = (await options.innerText()).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 14);
      await page.screenshot({ path: `${root}/options.png` });
    } catch (err) {
      // (a failed French check, not a failed join: back to the title screen, the guest goes on)
      french.error = err.message.split('\n')[0];
    }
    if (await frame.locator('.mc-options-screen, .settings-screen').count()) await frame.locator('body').press('Escape');
    await frame.locator('[data-test-id="servers-screen-button"]').waitFor({ timeout: 10000 });
  };
  /** From the client's main menu, its multiplayer list, then Join on the version's first server (the list's last Join). */
  const join = async (page, readTexts) => {
    const frame = await clientFrame(page);
    await frame.locator('[data-test-id="servers-screen-button"]').first().waitFor({ timeout: 90000 });
    if (readTexts && (hasFrench = await frenchInterface(frame))) await menuTexts(page, frame);
    await frame.locator('[data-test-id="servers-screen-button"]').first().click({ timeout: 30000 });
    // (the first server selected — the game's multiplayer screen opens with none, src-patches' ServersList.tsx —, then its
    // Join Server; a release before it had a Join on each row: the last one, the version's first server)
    await frame.locator('.server-row').first().click({ timeout: 30000 });
    await frame.getByText(/^(Join|Join Server|Rejoindre)$/).last().click({ timeout: 30000 });
  };
  // (a reserved name: refused on the page, nothing loaded)
  const reserved = manifest.minecraft.reserved?.[0];
  if (reserved) {
    const page = await open(reserved);
    await page.waitForFunction(() => document.querySelector('#loader .choices .error')?.textContent, null, { timeout: 15000 });
    console.log(`RESERVED ${reserved}: ${await page.textContent('#loader .choices .error')}`);
    await page.context().close();
  }
  // (names of this run's own: a name is its first chooser's for good, another run's are taken)
  const run = Math.random().toString(36).slice(2, 7), names = Array.from({ length: players }, (_, i) => `Check${run}${i + 1}`);
  const pages = [];
  for (const n of names) pages.push(await open(n));
  await Promise.all(pages.map((p, i) => join(p, i === 0)));
  // (each client joined: the server counts them; the client's player in its world — its own `bot`)
  // (the server's list of who is online: this run's names in it)
  const joined = async () => { const s = await status(); return names.filter((n) => s.players?.names?.includes(n)).length; };
  for (let i = 0; i < 90 && await joined() < players; i++) await new Promise((r) => setTimeout(r, 1000));
  const online = await joined();
  console.log(`JOINED ${online} / ${players} at ${at()} s`);
  const spawned = await Promise.all(pages.map((p) => p.waitForFunction(() => !!document.getElementById('game')?.contentWindow?.bot?.entity?.position, null, { timeout: 60000 }).then(() => true, () => false)));
  console.log(`SPAWNED ${spawned.filter(Boolean).length} / ${players} at ${at()} s`);
  // (its world shown: the client's loading screen closed)
  const shown = await Promise.all(pages.map((p) => p.waitForFunction(() => !!document.getElementById('game')?.contentWindow?.miscUiState?.gameLoaded, null, { timeout: 60000, polling: 100 }).then(() => { p.shown = at(); return true; }, () => false)));
  console.log(`SHOWN ${shown.filter(Boolean).length} / ${players} at ${at()} s`);
  for (const p of pages) console.log(`BYTES ${Math.round(p.bytes / 1024)} KB over HTTP before its world showed (${p.shown ?? 'not shown'} s)`);
  for (const p of pages) {
    const { start, closed } = p.terrain;
    console.log(`TERRAIN ${start && closed ? `${closed[0] - start} ms from the world's start to the terrain screen closing (${closed[1]})` : 'not measured'}`);
  }
  await new Promise((r) => setTimeout(r, seconds * 1000));
  // (with the release's French interface: the first guest's pause screen, then back to the game)
  let frenchOk = true;
  if (!hasFrench) console.log('FRENCH not in this release');
  else if (spawned[0]) {
    const frame = await clientFrame(pages[0]);
    try {
      await frame.evaluate(() => window.showModal({ reactType: 'pause-screen' }));
      await frame.locator('.screen-title').first().waitFor({ timeout: 10000 });
      french.pause = (await frame.locator('.screen-content').first().innerText()).split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 4);
      await pages[0].screenshot({ path: `${root}/pause.png` });
      await frame.locator('body').press('Escape');
    } catch (err) { french.error ??= err.message.split('\n')[0]; }
    // (the game's French: Solo, Multijoueur; its Options screen's Graphismes... — or the client's settings' own tab —;
    // Menu du jeu, Reprendre la partie)
    const has = (list, ...texts) => texts.every((t) => list?.includes(t));
    frenchOk = has(french.menu, 'Solo', 'Multijoueur') && (has(french.options, 'Graphismes...') || has(french.options, 'Rapide')) && has(french.pause, 'Menu du jeu', 'Reprendre la partie');
    console.log(`FRENCH ${frenchOk ? 'ok' : 'FAIL'} ${JSON.stringify(french)}`);
  }
  for (const [i, p] of pages.entries()) {
    const state = await p.evaluate(() => { const w = document.getElementById('game').contentWindow; return { pos: w.bot?.entity?.position && Object.values(w.bot.entity.position).map((v) => Math.round(v)), players: w.bot && Object.keys(w.bot.players ?? {}), version: w.bot?.version, fps: document.querySelector('#tbPerf .fps')?.textContent }; });
    console.log(`PLAYER ${names[i]} ${JSON.stringify(state)}`);
    await p.screenshot({ path: `${root}/player-${i + 1}.png` });
  }
  console.log(`EXTERNAL ${JSON.stringify([...external.values()])}`);
  if (errors.length) console.log(`PAGE ERRORS ${JSON.stringify(errors.slice(0, 10))}`);
  console.log(`RESULT ${online >= players && spawned.every(Boolean) && frenchOk ? 'ok' : 'fail'}`);
} finally { clearTimeout(deadline); await browser.close(); }
