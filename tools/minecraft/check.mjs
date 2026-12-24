// Browser check of a Minecraft port (docs/browser-ports.md, "Minecraft ports"): the home lists the version as available;
// on its page, each of --players guests (one browser context each: another device) chooses a name and plays — the web
// client loads in the page's frame on its main menu, Multiplayer shows the version's first server, Join, and
// the server then counts them online; a name reserved by the manifest (minecraft.reserved) is refused on the page. The
// requests the client made outside the site are listed (EXTERNAL): it should need none; an error nothing caught in a page
// (PAGE ERRORS, with the function it came from) fails the check: one a frame leaves the world undrawn, the player online
// all the same. The guests' browsers are French
// (fr-FR): when the release has its interface in the game's French — a language layer of its own (the client's
// window.translateText, src-patches/0031-french-interface.patch: uiLanguage.ts) and the game's French (its config's
// supportedLanguages) —, the first guest's interface must be in it (FRENCH, part of RESULT) — the title screen's buttons,
// its Options screen, the pause screen —, the game's own texts where it has them (menu.singleplayer "Solo", menu.game
// "Menu du jeu"…); a release before it is checked without (FRENCH: not in this release). Evidence (screenshots) under
// /tmp/orthros-scratch/minecraft-check-<manifest>/.
// Start it through the browser slot guard:
//   tools/with-browser-slot.sh node tools/minecraft/check.mjs <manifest> [--url http://127.0.0.1:8080] [--players 2]
//     [--version 26.1] [--seconds 20] [--deadline 240] [--net <KB/s>] [--requests <file>]
// --name-wait <s>: each guest stays that long on the port's page before Play (a player reading it and choosing a name:
// play.js brings the client's files ahead meanwhile). --client-settings <json>: the client's stored settings
// (its changedSettings) before it starts, e.g. '{"rendererMesher":"legacy-js"}' for the JavaScript mesher.
// --net: every page's link slowed to that rate (and 100 ms of latency) — a first visit on a slow connection. Each guest's
// world shown (the loading screen closed: SHOWN) and the bytes its page took over HTTP until then (BYTES: the client's
// files, its game data, textures…; the game's own WebSocket traffic apart) — what a first join costs a slow link.
// --requests <file>: the first guest's requests until its world showed, in that file (JSON: address, start, end, KB),
// and what they are in short (REQUESTS) — tools/minecraft/first-download.mjs compares two such files. With --players 1
// --seconds 1 --net 85 it is the measure of a first join on a slow link (docs/browser-ports.md, "What a first visit
// downloads").
// Each guest's in-game interface (its hotbar, or in spectator mode the interface mounted: HUD, part of RESULT), with the time it came after its world showed — the
// game shows its world with it (0 s: the join loads it before the world shows).
// Each guest's terrain screen ("Chargement du terrain...", the client's levelLoad.ts): the time from its world's start
// (the player's first position: the client's "bot spawned" log) to that screen closing, and why it closed (TERRAIN) —
// the renderer's part of a join (0082-first-terrain-meshing.patch: 12.9 s at 85 KB/s before, the WASM mesher fetched
// only then).
// Its guests are not signed in: on a site whose libraries are invite-only (the live one) run it from the machine against
// the server's own loopback port (--url http://127.0.0.1:8095 for orthros.service), a local request without
// X-Forwarded-For reading every game; through the public front it would find the version in no library.
// --hidden <minutes>: one guest, whose tab is then hidden behind another tab of its window for that long — a player who
// switched tabs — and must stay on the server (HIDDEN, part of RESULT): the server's list polled every 15 s, the client
// not disconnected, its page really hidden (its visibility changes recorded in the page) and throttled as Chrome
// throttles a hidden tab (the longest gap of a 1-second timer: ~1 s while the tab is audible, the client's silent
// keep-awake sound; up to a minute under the intensive throttling of a silent tab hidden 5 minutes). That takes a real
// browser: Chrome started directly in a window — under Xvfb (xvfb-run) —, none of Playwright's switches that turn the
// background throttling off, driven over CDP without its focus emulation (connectOverCDP noDefaults: a page it
// emulates stays "visible"); no --autoplay-policy switch either: the keep-awake starts from the Join click, as a
// player's.
//   tools/with-browser-slot.sh xvfb-run -a -s '-screen 0 1280x800x24' node tools/minecraft/check.mjs <manifest>
//     --url <server> --hidden 10 --deadline 900
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const [name] = args;
if (!name || name.startsWith('--')) { console.error('usage: check.mjs <manifest> [--url u] [--players n] [--version v] [--seconds s] [--net KB/s] [--requests file] [--hidden minutes]'); process.exit(2); }
const hidden = arg('--hidden') === undefined ? 0 : Number(arg('--hidden'));
if (hidden && !process.env.DISPLAY) { console.error('--hidden needs a display: run it under xvfb-run'); process.exit(2); }
const base = arg('--url') ?? 'http://127.0.0.1:8080', players = hidden ? 1 : Number(arg('--players') ?? 2), seconds = Number(arg('--seconds') ?? 20);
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

/** --hidden: Chrome itself in a window (its DevTools port read from its profile), connected without Playwright's defaults */
let chrome = null;
// (never left running: on the deadline's exit too)
process.on('exit', () => { try { chrome?.kill('SIGKILL'); } catch { /* gone */ } });
const launch = async () => {
  if (!hidden) return chromium.launch({ headless: true, channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] });
  const profile = fs.mkdtempSync(`${root}/hidden-`);
  chrome = spawn(chromium.executablePath(), [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--disable-search-engine-choice-screen', '--disable-sync', '--disable-component-update', '--disable-background-networking', '--password-store=basic',
    '--enable-unsafe-swiftshader', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), '--window-size=1280,800', '--window-position=0,0', '--lang=fr-FR',
    'about:blank'], { stdio: 'ignore', env: { ...process.env, LANGUAGE: 'fr' } });
  chrome.profile = profile;
  let port;
  for (let i = 0; i < 100 && !port; i++) { await new Promise((r) => setTimeout(r, 200)); try { port = fs.readFileSync(`${profile}/DevToolsActivePort`, 'utf8').split('\n')[0]; } catch { /* not yet */ } }
  if (!port) throw new Error('Chrome did not start');
  return chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
};
const browser = await launch();
const external = new Map(), errors = [];
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1);
try {
  /** A guest on the page: its name chosen, Play — the page as it is then. */
  const open = async (who, version = arg('--version'), wait = 0) => {
    // (--hidden: the window's own tab, in the browser's own context; the page's audio contexts listed for the record)
    const context = hidden ? browser.contexts()[0] : await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR' });
    if (hidden) {
      await context.addInitScript(() => {
        const Audio = window.AudioContext; if (!Audio) return;
        const made = window.__checkAudioContexts = [];
        window.AudioContext = class extends Audio { constructor(...a) { super(...a); made.push(this); } };
      });
    }
    if (arg('--client-settings')) {
      await context.addInitScript((json) => { if (/\/app\//.test(location.pathname)) localStorage.setItem('changedSettings', json); }, JSON.stringify(JSON.parse(arg('--client-settings'))));
    }
    const page = hidden ? (context.pages()[0] ?? await context.newPage()) : await context.newPage();
    if (arg('--net')) {
      const cdp = await context.newCDPSession(page), rate = Number(arg('--net')) * 1024;
      await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: rate, uploadThroughput: rate });
    }
    // (the bytes it took over HTTP — body and headers as they came, compressed —, until its world showed)
    page.bytes = 0; page.requests = [];
    // (the terrain screen: the client's logs at its world's start and when the screen closes)
    page.terrain = {};
    page.on('console', (m) => {
      const text = m.text();
      if (text.startsWith('bot spawned')) page.terrain.start ??= Date.now();
      else if (text.startsWith('Loading terrain: ') && !page.terrain.closed) page.terrain.closed = [Date.now(), text.slice(17)];
    });
    page.on('requestfinished', async (r) => { try { const z = await r.sizes(); if (page.shown === undefined) { const bytes = z.responseBodySize + z.responseHeadersSize, t = r.timing(); page.bytes += bytes; page.requests.push({ url: r.url().replace(base, ''), start: Math.round(t.startTime - t0) / 1000, end: Math.round(t.startTime + t.responseEnd - t0) / 1000, KB: Math.round(bytes / 102.4) / 10 }); } } catch { /* gone */ } });
    page.on('request', (r) => { const u = new URL(r.url()); if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return; if (u.origin !== base && !u.origin.startsWith(base.replace(/^http/, 'ws')) && !external.has(u.origin)) external.set(u.origin, r.url()); });
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message} (${/\n\s*at (?:async )?([^\s(]+)/.exec(e.stack ?? '')?.[1] ?? 'no stack'})`));
    await page.goto(`${base}${listed.launchUrl}`);
    await page.waitForSelector('#mcName');
    if (wait) await page.waitForTimeout(wait * 1000);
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
    page.titleAt = at();
    if (readTexts && (hasFrench = await frenchInterface(frame))) await menuTexts(page, frame);
    await frame.locator('[data-test-id="servers-screen-button"]').first().click({ timeout: 30000 });
    // (the first server selected — the game's multiplayer screen opens with none, src-patches' ServersList.tsx —, then its
    // Join Server; a release before it had a Join on each row: the last one, the version's first server)
    await frame.locator('.server-row').first().click({ timeout: 30000 });
    await frame.getByText(/^(Join|Join Server|Rejoindre)$/).last().click({ timeout: 30000 });
    page.joinAt = at();
    // (its world shown: the client's loading screen closed — watched from here: the server's list, cached some seconds,
    // told the player joined up to 5 s after that)
    page.showing = page.waitForFunction(() => !!document.getElementById('game')?.contentWindow?.miscUiState?.gameLoaded, null, { timeout: 180000, polling: 100 })
      .then(() => { page.shown = at(); return true; }, () => false);
    // (its in-game interface — the hotbar —: the game shows its world with it; HUD, the time it came after the world. A
    // spectator's hotbar shows only while its menu is open: the interface mounted then, InGameUi's data-in-game-ui)
    page.hudShowing = page.waitForFunction(() => {
      const game = document.getElementById('game')?.contentWindow;
      const doc = game?.document;
      if (!doc) return false;
      if (doc.querySelector('.hotbar, .spectator-hotbar')) return true;
      return game.bot?.game?.gameMode === 'spectator' && !!doc.querySelector('[data-in-game-ui]');
    }, null, { timeout: 180000, polling: 100 })
      .then(() => { page.hudAt = at(); return true; }, () => false);
  };
  // (a reserved name: refused on the page, nothing loaded)
  const reserved = manifest.minecraft.reserved?.[0];
  if (reserved && !hidden) {
    const page = await open(reserved);
    await page.waitForFunction(() => document.querySelector('#loader .choices .error')?.textContent, null, { timeout: 15000 });
    console.log(`RESERVED ${reserved}: ${await page.textContent('#loader .choices .error')}`);
    await page.context().close();
  }
  // (names of this run's own: a name is its first chooser's for good, another run's are taken)
  const run = Math.random().toString(36).slice(2, 7), names = Array.from({ length: players }, (_, i) => `Check${run}${i + 1}`);
  const pages = [];
  for (const n of names) pages.push(await open(n, undefined, Number(arg('--name-wait') ?? 0)));
  await Promise.all(pages.map((p, i) => join(p, i === 0)));
  // (each client joined: the server counts them; the client's player in its world — its own `bot`)
  // (the server's list of who is online: this run's names in it)
  const joined = async () => { const s = await status(); return names.filter((n) => s.players?.names?.includes(n)).length; };
  for (let i = 0; i < 90 && await joined() < players; i++) await new Promise((r) => setTimeout(r, 1000));
  const online = await joined();
  console.log(`JOINED ${online} / ${players} at ${at()} s`);
  const spawned = await Promise.all(pages.map((p) => p.waitForFunction(() => !!document.getElementById('game')?.contentWindow?.bot?.entity?.position, null, { timeout: 60000 }).then(() => true, () => false)));
  console.log(`SPAWNED ${spawned.filter(Boolean).length} / ${players} at ${at()} s`);
  const shown = await Promise.all(pages.map((p) => Promise.race([p.showing, new Promise((r) => setTimeout(() => r(false), 60000))])));
  console.log(`SHOWN ${shown.filter(Boolean).length} / ${players} at ${pages.map((p) => p.shown ?? '-').join(', ')} s`);
  for (const p of pages) console.log(`BYTES ${Math.round(p.bytes / 1024)} KB over HTTP before its world showed (${p.shown ?? 'not shown'} s)`);
  const huds = await Promise.all(pages.map((p) => Promise.race([p.hudShowing, new Promise((r) => setTimeout(() => r(false), 30000))])));
  console.log(`HUD ${huds.filter(Boolean).length} / ${players} at ${pages.map((p) => (p.hudAt === undefined ? '-' : `${p.hudAt} s (${p.shown === undefined ? '?' : `${Math.max(0, p.hudAt - p.shown).toFixed(1)} s after the world`})`)).join(', ')}`);
  for (const p of pages) {
    const { start, closed } = p.terrain;
    console.log(`TERRAIN ${start && closed ? `${closed[0] - start} ms from the world's start to the terrain screen closing (${closed[1]})` : 'not measured'}`);
  }
  if (arg('--requests')) {
    const [p] = pages;
    fs.writeFileSync(arg('--requests'), JSON.stringify({ manifest: name, engine: manifest.minecraft.engine, net: arg('--net') ?? null, title: +p.titleAt, join: +p.joinAt, shown: +(p.shown ?? NaN), requests: p.requests }, null, 1));
    console.log(`REQUESTS ${p.requests.length} before the world showed, title screen at ${p.titleAt} s, Join at ${p.joinAt} s: ${arg('--requests')}`);
  }
  await new Promise((r) => setTimeout(r, seconds * 1000));
  // (with the release's French interface: the first guest's pause screen, then back to the game)
  let frenchOk = true;
  if (!hasFrench) console.log('FRENCH not in this release');
  else if (spawned[0]) {
    const frame = await clientFrame(pages[0]);
    try {
      // (an idle guest killed by a mob, before or meanwhile: its death screen, over which no other opens, left first)
      const respawn = frame.getByText(/^(Respawn|Ressusciter)$/).first();
      for (let turn = 1; ; turn++) {
        if (await respawn.isVisible()) { await respawn.click(); await respawn.waitFor({ state: 'hidden', timeout: 10000 }); }
        await frame.evaluate(() => window.showModal({ reactType: 'pause-screen' }));
        try { await frame.locator('.screen-title').first().waitFor({ timeout: 10000 }); break; } catch (err) { if (turn === 3 || !await respawn.isVisible()) throw err; }
      }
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
  // (--hidden: the guest's tab hidden behind a new one for that long; the server's list read every 15 s)
  let hiddenOk = true;
  if (hidden) {
    hiddenOk = false;
    const [page] = pages, frame = await clientFrame(page), who = names[0];
    if (spawned[0]) {
      // (the page's own record: its visibility changes, a 1-second timer's gaps, the keep-alives answered, the end)
      await frame.evaluate(() => {
        const w = window, r = w.__hiddenCheck = { vis: [[Date.now(), document.visibilityState]], gaps: [], keepAlives: 0, end: null, kicked: null };
        let last = performance.now();
        document.addEventListener('visibilitychange', () => r.vis.push([Date.now(), document.visibilityState]));
        setInterval(() => { const n = performance.now(); if (document.visibilityState === 'hidden') r.gaps.push(Math.round(n - last)); last = n; }, 1000);
        w.bot._client.on('keep_alive', () => { r.keepAlives++; });
        w.bot.on('end', (reason) => { r.end = String(reason); });
        w.bot.on('kicked', (reason) => { r.kicked = typeof reason === 'string' ? reason : JSON.stringify(reason); });
      });
      const other = await page.context().newPage();
      await page.waitForTimeout(2000);
      const visibility = await page.evaluate(() => document.visibilityState);
      console.log(`HIDDEN ${who}'s tab behind another tab: ${visibility}, for ${hidden} min`);
      const t1 = Date.now(), away = [];
      for (let n = 1; Date.now() - t1 < hidden * 60000; n++) {
        await new Promise((r) => setTimeout(r, Math.min(15000, hidden * 60000 - (Date.now() - t1))));
        const s = await status().catch(() => null);
        if (!s?.players?.names?.includes(who)) away.push(Math.round((Date.now() - t1) / 1000));
        if (n % 8 === 0) console.log(`HIDDEN ${((Date.now() - t1) / 60000).toFixed(1)} min: ${away.length ? `NOT online at ${away.join(', ')} s` : 'online'}`);
      }
      await page.bringToFront(); await other.close();
      await page.waitForTimeout(3000);
      const r = await frame.evaluate(() => {
        const c = window.__hiddenCheck, sorted = [...c.gaps].sort((a, b) => a - b);
        return { vis: c.vis.map(([t, v]) => v), keepAlives: c.keepAlives, end: c.end, kicked: c.kicked, timerTicks: c.gaps.length,
          gapMedian: sorted[Math.floor(sorted.length / 2)] ?? null, gapMax: sorted.at(-1) ?? null,
          audio: (window.__checkAudioContexts ?? []).map((a) => a.state), inWorld: !!window.bot?.entity?.position };
      });
      const s = await status().catch(() => null), still = !!s?.players?.names?.includes(who);
      await page.screenshot({ path: `${root}/hidden-after.png` });
      hiddenOk = visibility === 'hidden' && r.vis.includes('hidden') && !away.length && still && !r.end && !r.kicked && r.inWorld;
      console.log(`HIDDEN ${hiddenOk ? 'ok' : 'FAIL'} ${JSON.stringify({ minutes: hidden, away, onlineAfter: still, ...r })}`);
    } else console.log('HIDDEN FAIL: the guest never spawned');
  }
  console.log(`EXTERNAL ${JSON.stringify([...external.values()])}`);
  if (errors.length) console.log(`PAGE ERRORS ${errors.length}: ${JSON.stringify([...new Set(errors)].slice(0, 10))}`);
  console.log(`RESULT ${online >= players && spawned.every(Boolean) && huds.every(Boolean) && frenchOk && hiddenOk && !errors.length ? 'ok' : 'fail'}`);
} finally {
  clearTimeout(deadline);
  await browser.close().catch(() => {});
  if (chrome) { chrome.kill('SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); chrome.kill('SIGKILL'); fs.rmSync(chrome.profile, { recursive: true, force: true }); }
}
